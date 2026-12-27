import prisma from '../db.js';
import { broadcast } from './wsHub.js';
import { generateBallCommentary, generateInningsSummary } from './llm.js';

const BATTERS = ['V. Kohli', 'R. Sharma', 'S. Gill', 'S. Yadav', 'H. Pandya', 'R. Jadeja'];
const BOWLERS = ['P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'];
const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run out'];

const BUCKETS = ['0-5', '6-10', '11+'];

function getBucketIndex(runs) {
  if (runs <= 5) return 0;
  if (runs <= 10) return 1;
  return 2;
}

export async function getLeaderboard(matchId) {
  const preds = await prisma.prediction.findMany({
    where: { matchId },
    include: { user: { select: { id: true, name: true } } }
  });

  const map = new Map();
  for (const p of preds) {
    if (!map.has(p.userId)) {
      map.set(p.userId, {
        userId: p.userId,
        name: p.user.name,
        points: 0,
        predictionsCount: 0
      });
    }
    const entry = map.get(p.userId);
    entry.predictionsCount += 1;
    if (p.points !== null) {
      entry.points += p.points;
    }
  }

  return Array.from(map.values()).sort((a, b) => b.points - a.points);
}

async function scoreOverPredictions(matchId, innings, over) {
  const overBalls = await prisma.ball.findMany({
    where: { matchId, innings, over }
  });
  const totalRuns = overBalls.reduce((sum, b) => sum + b.runs + b.extraRuns, 0);
  const actualIdx = getBucketIndex(totalRuns);

  const preds = await prisma.prediction.findMany({
    where: { matchId, innings, over, points: null }
  });

  for (const p of preds) {
    const predIdx = BUCKETS.indexOf(p.bucket);
    const diff = Math.abs(predIdx - actualIdx);
    const points = diff === 0 ? 10 : diff === 1 ? 3 : 0;
    await prisma.prediction.update({
      where: { id: p.id },
      data: { points }
    });
  }

  const leaderboard = await getLeaderboard(matchId);
  broadcast(matchId, { type: 'leaderboard', leaderboard });
}

function generateRandomDelivery(match) {
  const roll = Math.random();
  let runs = 0;
  let extraRuns = 0;
  let extraType = 'none';
  let isLegal = true;
  let isWicket = false;
  let wicketType = null;

  if (roll < 0.05) {
    extraType = 'wide';
    extraRuns = 1;
    isLegal = false;
  } else if (roll < 0.08) {
    extraType = 'noball';
    extraRuns = 1;
    runs = Math.random() < 0.3 ? 4 : 1;
    isLegal = false;
  } else if (roll < 0.14) {
    isWicket = true;
    wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
  } else if (roll < 0.42) {
    runs = 0;
  } else if (roll < 0.72) {
    runs = 1;
  } else if (roll < 0.82) {
    runs = 2;
  } else if (roll < 0.93) {
    runs = 4;
  } else {
    runs = 6;
  }

  const batter = BATTERS[match.wickets % BATTERS.length];
  const bowler = BOWLERS[(match.currentOver - 1) % BOWLERS.length];

  return { runs, extraRuns, extraType, isLegal, isWicket, wicketType, batter, bowler };
}

// Track monotonic seq in memory per match to guarantee <100ms broadcast without waiting for DB
const seqCache = new Map();

async function getNextSeq(matchId) {
  if (!seqCache.has(matchId)) {
    const last = await prisma.ball.findFirst({
      where: { matchId },
      orderBy: { seq: 'desc' },
      select: { seq: true }
    });
    seqCache.set(matchId, last ? last.seq : 0);
  }
  const next = seqCache.get(matchId) + 1;
  seqCache.set(matchId, next);
  return next;
}

export async function stepMatch(matchId) {
  const match = await prisma.match.findUnique({ where: { id: matchId } });
  if (!match) throw new Error('Match not found');

  const delivery = generateRandomDelivery(match);
  const seq = await getNextSeq(matchId);

  const newLegalBalls = match.legalBalls + (delivery.isLegal ? 1 : 0);
  const over = Math.floor(match.legalBalls / 6) + 1;
  const ballInOver = delivery.isLegal ? (match.legalBalls % 6) + 1 : (match.legalBalls % 6) || 1;
  const newRuns = match.runs + delivery.runs + delivery.extraRuns;
  const newWickets = match.wickets + (delivery.isWicket ? 1 : 0);
  const newCurrentOver = Math.floor(newLegalBalls / 6) + 1;

  const ballPayload = {
    id: `ball-${matchId}-${seq}`,
    matchId,
    seq,
    innings: match.currentInnings,
    over,
    ballInOver,
    runs: delivery.runs,
    extraRuns: delivery.extraRuns,
    extraType: delivery.extraType,
    isLegal: delivery.isLegal,
    isWicket: delivery.isWicket,
    wicketType: delivery.wicketType,
    batter: delivery.batter,
    bowler: delivery.bowler,
    commentary: null,
    createdAt: new Date().toISOString()
  };

  // 1. Broadcast immediately from memory (<100ms)
  broadcast(matchId, { type: 'ball', ...ballPayload });

  // 2. Persist ball and update match state
  await prisma.ball.create({
    data: {
      id: ballPayload.id,
      matchId: ballPayload.matchId,
      seq: ballPayload.seq,
      innings: ballPayload.innings,
      over: ballPayload.over,
      ballInOver: ballPayload.ballInOver,
      runs: ballPayload.runs,
      extraRuns: ballPayload.extraRuns,
      extraType: ballPayload.extraType,
      isLegal: ballPayload.isLegal,
      isWicket: ballPayload.isWicket,
      wicketType: ballPayload.wicketType,
      batter: ballPayload.batter,
      bowler: ballPayload.bowler
    }
  });

  let updatedMatch = await prisma.match.update({
    where: { id: matchId },
    data: {
      runs: newRuns,
      wickets: newWickets,
      legalBalls: newLegalBalls,
      currentOver: newCurrentOver
    }
  });

  // 3. Score over predictions if 6th legal ball just completed
  if (delivery.isLegal && newLegalBalls % 6 === 0) {
    scoreOverPredictions(matchId, match.currentInnings, over).catch(() => {});
  }

  // 4. Check innings completion (20 overs or 10 wickets)
  if (newLegalBalls >= 120 || newWickets >= 10) {
    const allBalls = await prisma.ball.findMany({
      where: { matchId, innings: match.currentInnings },
      orderBy: { seq: 'asc' }
    });
    const highlights = await generateInningsSummary(updatedMatch, allBalls);
    broadcast(matchId, { type: 'summary', highlights });

    updatedMatch = await prisma.match.update({
      where: { id: matchId },
      data: {
        currentInnings: match.currentInnings + 1,
        currentOver: 1,
        runs: 0,
        wickets: 0,
        legalBalls: 0
      }
    });
  }

  // 5. Non-blocking AI commentary
  generateBallCommentary(ballPayload)
    .then(async (commentary) => {
      await prisma.ball.update({
        where: { id: ballPayload.id },
        data: { commentary }
      });
      broadcast(matchId, { type: 'commentary', seq: ballPayload.seq, commentary });
    })
    .catch(() => {});

  return { ball: ballPayload, match: updatedMatch };
}

export async function resetMatch(matchId) {
  const updatedMatch = await prisma.match.update({
    where: { id: matchId },
    data: {
      currentInnings: 1,
      currentOver: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0
    }
  });
  return { ball: null, match: updatedMatch };
}

export function startDemoSimulator() {
  setInterval(() => {
    stepMatch('demo').catch(() => {});
  }, 3000);
}
