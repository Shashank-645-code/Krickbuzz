import { Router } from 'express';
import prisma from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { stepMatch, resetMatch, getLeaderboard } from '../services/simulator.js';
import { broadcast } from '../services/wsHub.js';
import { moderateText, askMatch, generateInningsSummary } from '../services/llm.js';

const router = Router();

// Per-user sliding window rate limiter: max 5 messages per 10 seconds
const chatRateMap = new Map(); // userId -> number[] (timestamps in ms)

function formatMatch(m) {
  const overs = `${Math.floor(m.legalBalls / 6)}.${m.legalBalls % 6}`;
  const runRate = m.legalBalls > 0 ? Number(((m.runs / m.legalBalls) * 6).toFixed(2)) : 0;
  return {
    id: m.id,
    title: m.title,
    teamA: m.teamA,
    teamB: m.teamB,
    status: m.status,
    currentInnings: m.currentInnings,
    currentOver: m.currentOver,
    runs: m.runs,
    wickets: m.wickets,
    legalBalls: m.legalBalls,
    overs,
    runRate
  };
}

router.get('/', async (_req, res) => {
  try {
    const matches = await prisma.match.findMany();
    return res.status(200).json({ matches: matches.map(formatMatch) });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch matches' });
  }
});

router.get('/:id/balls', async (req, res) => {
  try {
    const since = Number(req.query.since || 0);
    const balls = await prisma.ball.findMany({
      where: { matchId: req.params.id, seq: { gt: since } },
      orderBy: { seq: 'asc' }
    });
    return res.status(200).json({ balls });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch balls' });
  }
});

router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
  try {
    const action = req.body?.action || 'step';
    if (action === 'reset') {
      const result = await resetMatch(req.params.id);
      return res.status(200).json({ ball: result.ball, match: formatMatch(result.match) });
    }
    const result = await stepMatch(req.params.id);
    return res.status(200).json({ ball: result.ball, match: formatMatch(result.match) });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Simulation failed' });
  }
});

router.post('/:id/predictions', requireAuth, async (req, res) => {
  try {
    const { innings, over, bucket } = req.body || {};
    if (!['0-5', '6-10', '11+'].includes(bucket)) {
      return res.status(400).json({ error: 'Invalid bucket. Must be "0-5", "6-10", or "11+"' });
    }

    const match = await prisma.match.findUnique({ where: { id: req.params.id } });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const innNum = Number(innings);
    const overNum = Number(over);

    if (innNum < match.currentInnings || (innNum === match.currentInnings && overNum <= match.currentOver)) {
      return res.status(400).json({ error: 'Predictions locked for this over' });
    }

    const existing = await prisma.prediction.findUnique({
      where: {
        matchId_userId_innings_over: {
          matchId: req.params.id,
          userId: req.user.id,
          innings: innNum,
          over: overNum
        }
      }
    });

    if (existing) {
      return res.status(409).json({ error: 'Already predicted for this over' });
    }

    const prediction = await prisma.prediction.create({
      data: {
        matchId: req.params.id,
        userId: req.user.id,
        innings: innNum,
        over: overNum,
        bucket
      }
    });

    return res.status(201).json({ prediction });
  } catch {
    return res.status(500).json({ error: 'Failed to save prediction' });
  }
});

router.get('/:id/leaderboard', async (req, res) => {
  try {
    const leaderboard = await getLeaderboard(req.params.id);
    return res.status(200).json({ leaderboard });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch leaderboard' });
  }
});

router.post('/:id/chat', requireAuth, async (req, res) => {
  try {
    const text = (req.body?.text || '').trim();
    if (!text) {
      return res.status(400).json({ error: 'Message text cannot be empty' });
    }

    // Sliding window rate limit: max 5 messages per 10 seconds
    const now = Date.now();
    const timestamps = (chatRateMap.get(req.user.id) || []).filter((t) => now - t < 10000);
    if (timestamps.length >= 5) {
      return res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
    }
    timestamps.push(now);
    chatRateMap.set(req.user.id, timestamps);

    // AI + keyword moderation
    const mod = await moderateText(text);
    if (mod.blocked) {
      return res.status(422).json({ error: 'Message blocked by AI moderation' });
    }

    const saved = await prisma.chatMessage.create({
      data: {
        matchId: req.params.id,
        userId: req.user.id,
        userName: req.user.name,
        text
      }
    });

    const message = {
      id: saved.id,
      userId: saved.userId,
      userName: saved.userName,
      text: saved.text,
      createdAt: saved.createdAt
    };

    broadcast(req.params.id, { type: 'chat', message });
    return res.status(201).json({ message });
  } catch {
    return res.status(500).json({ error: 'Failed to send chat message' });
  }
});

router.post('/:id/ask', async (req, res) => {
  try {
    const question = (req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'Question is required' });
    }

    const match = await prisma.match.findUnique({ where: { id: req.params.id } });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const balls = await prisma.ball.findMany({
      where: { matchId: req.params.id },
      orderBy: { seq: 'asc' }
    });

    const answer = await askMatch(match, balls, question);
    return res.status(200).json({ answer });
  } catch {
    return res.status(500).json({ error: 'Failed to answer question' });
  }
});

router.get('/:id/summary', async (req, res) => {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.id } });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const balls = await prisma.ball.findMany({
      where: { matchId: req.params.id, innings: match.currentInnings },
      orderBy: { seq: 'asc' }
    });

    const highlights = await generateInningsSummary(match, balls);
    return res.status(200).json({ highlights });
  } catch {
    return res.status(500).json({ error: 'Failed to generate summary' });
  }
});

export default router;
