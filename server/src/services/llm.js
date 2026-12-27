const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();

const PROFANITY_LIST = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'cunt',
  'slut', 'whore', 'idiot', 'moron', 'retard', 'kill yourself', 'kys'
];

async function callLLM(systemPrompt, userPrompt, temperature = 0) {
  if (!LLM_API_KEY) return null;

  try {
    if (LLM_PROVIDER === 'groq') {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${LLM_API_KEY}`
        },
        body: JSON.stringify({
          model: 'llama-3.1-8b-instant',
          temperature,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        })
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.choices?.[0]?.message?.content?.trim() || null;
    } else {
      // Gemini 2.5 Flash
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${LLM_API_KEY}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature }
        })
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }
  } catch {
    return null;
  }
}

export async function generateBallCommentary(ball) {
  const fallback = (() => {
    const overBall = `${ball.over - 1}.${ball.ballInOver}`;
    if (ball.isWicket) {
      return `${overBall} WICKET! ${ball.bowler} removes ${ball.batter} (${ball.wicketType || 'out'})!`;
    }
    if (ball.extraType === 'wide') {
      return `${overBall} Wide ball from ${ball.bowler}, ${ball.extraRuns} extra run(s) to the total.`;
    }
    if (ball.extraType === 'noball') {
      return `${overBall} No-ball by ${ball.bowler}! ${ball.batter} takes ${ball.runs} off the bat.`;
    }
    if (ball.runs === 6) {
      return `${overBall} SIX! ${ball.batter} launches ${ball.bowler} into the stands!`;
    }
    if (ball.runs === 4) {
      return `${overBall} FOUR! Crisp boundary by ${ball.batter} off ${ball.bowler}.`;
    }
    if (ball.runs === 0) {
      return `${overBall} Dot ball. ${ball.bowler} keeps ${ball.batter} quiet.`;
    }
    return `${overBall} ${ball.batter} works ${ball.bowler} for ${ball.runs} run${ball.runs > 1 ? 's' : ''}.`;
  })();

  if (!LLM_API_KEY) return fallback;

  const sys = 'You are a live cricket commentator. Write 1 crisp, exciting commentary sentence using ONLY the provided ball facts. Do not invent any other facts.';
  const usr = JSON.stringify({
    over: ball.over,
    ballInOver: ball.ballInOver,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    extraRuns: ball.extraRuns,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType
  });

  const aiLine = await callLLM(sys, usr, 0.3);
  return aiLine || fallback;
}

export async function moderateText(text) {
  const lower = text.toLowerCase();
  for (const word of PROFANITY_LIST) {
    if (lower.includes(word)) {
      return { blocked: true, reason: 'profanity_keyword' };
    }
  }

  if (LLM_API_KEY) {
    const sys = 'You are a chat moderator. Reply ONLY "BLOCK" if the message contains hate speech, harassment, slurs, or severe toxicity, otherwise reply "ALLOW".';
    const verdict = await callLLM(sys, text, 0);
    if (verdict && verdict.toUpperCase().includes('BLOCK')) {
      return { blocked: true, reason: 'llm_moderation' };
    }
  }

  return { blocked: false };
}

export function aggregateMatchStats(match, balls) {
  const batters = {};
  const bowlers = {};
  const overTotals = {};

  for (const b of balls) {
    if (!batters[b.batter]) {
      batters[b.batter] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
    }
    if (b.extraType !== 'wide') {
      batters[b.batter].balls += 1;
    }
    batters[b.batter].runs += b.runs;
    if (b.runs === 4) batters[b.batter].fours += 1;
    if (b.runs === 6) batters[b.batter].sixes += 1;
    if (b.isWicket) batters[b.batter].out = true;

    if (!bowlers[b.bowler]) {
      bowlers[b.bowler] = { legalBalls: 0, runsConceded: 0, wickets: 0 };
    }
    if (b.isLegal) bowlers[b.bowler].legalBalls += 1;
    bowlers[b.bowler].runsConceded += b.runs + b.extraRuns;
    if (b.isWicket) bowlers[b.bowler].wickets += 1;

    const overKey = `Innings ${b.innings} Over ${b.over}`;
    overTotals[overKey] = (overTotals[overKey] || 0) + b.runs + b.extraRuns;
  }

  const oversStr = `${Math.floor(match.legalBalls / 6)}.${match.legalBalls % 6}`;
  const runRate = match.legalBalls > 0
    ? Number(((match.runs / match.legalBalls) * 6).toFixed(2))
    : 0;

  return {
    matchScore: `${match.runs}/${match.wickets}`,
    wickets: match.wickets,
    overs: oversStr,
    runRate,
    batters,
    bowlers,
    overTotals
  };
}

export async function askMatch(match, balls, question) {
  const stats = aggregateMatchStats(match, balls);

  if (LLM_API_KEY) {
    const sys = `You are a cricket match analyst. Answer ONLY using facts and numbers explicitly present in the provided MATCH_DATA JSON. Do NOT invent, estimate, or extrapolate any statistic or player not in MATCH_DATA. If the answer cannot be determined from MATCH_DATA, reply exactly: 'I cannot answer that from the available match data.'`;
    const usr = `MATCH_DATA:\n${JSON.stringify(stats)}\n\nQUESTION: ${question}`;
    const ans = await callLLM(sys, usr, 0);
    if (ans) return ans;
  }

  // Deterministic grounded fallback when LLM_API_KEY is absent
  const q = question.toLowerCase();
  if (q.includes('toss') || q.includes('weather') || q.includes('umpire') || q.includes('stadium')) {
    return 'I cannot answer that from the available match data.';
  }
  if (q.includes('run rate') || q.includes('crr')) {
    return `The current run rate is ${stats.runRate} (${stats.matchScore} in ${stats.overs} overs).`;
  }
  if (q.includes('score') || q.includes('total')) {
    return `The match score is ${stats.matchScore} in ${stats.overs} overs.`;
  }
  if (q.includes('top scorer') || q.includes('batter') || q.includes('batsman') || q.includes('runs')) {
    const entries = Object.entries(stats.batters);
    if (entries.length === 0) return 'I cannot answer that from the available match data.';
    entries.sort((a, b) => b[1].runs - a[1].runs);
    const [name, s] = entries[0];
    return `${name} is the top scorer with ${s.runs} runs off ${s.balls} balls (${s.fours} fours, ${s.sixes} sixes).`;
  }
  if (q.includes('bowler') || q.includes('wicket')) {
    const entries = Object.entries(stats.bowlers);
    if (entries.length === 0) return 'I cannot answer that from the available match data.';
    entries.sort((a, b) => b[1].wickets - a[1].wickets || a[1].runsConceded - b[1].runsConceded);
    const [name, s] = entries[0];
    return `${name} leads the bowling with ${s.wickets} wicket(s) for ${s.runsConceded} runs in ${s.legalBalls} legal balls.`;
  }

  return 'I cannot answer that from the available match data.';
}

export async function generateInningsSummary(match, balls) {
  const stats = aggregateMatchStats(match, balls);
  const batterEntries = Object.entries(stats.batters).sort((a, b) => b[1].runs - a[1].runs);
  const bowlerEntries = Object.entries(stats.bowlers).sort((a, b) => b[1].wickets - a[1].wickets || a[1].runsConceded - b[1].runsConceded);

  const highlights = [
    `Team total stands at ${stats.matchScore} in ${stats.overs} overs at a run rate of ${stats.runRate}.`,
    batterEntries.length > 0
      ? `Top batter: ${batterEntries[0][0]} with ${batterEntries[0][1].runs} runs (${batterEntries[0][1].balls} balls).`
      : 'No batting performances recorded yet.',
    bowlerEntries.length > 0
      ? `Top bowler: ${bowlerEntries[0][0]} with ${bowlerEntries[0][1].wickets} wicket(s) for ${bowlerEntries[0][1].runsConceded} runs.`
      : 'No bowling performances recorded yet.'
  ];

  return highlights;
}
