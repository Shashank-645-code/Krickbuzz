import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  MessageSquare,
  Mic,
  MicOff,
  Send,
  Shield,
  Sparkles,
  Trophy,
  User,
  Wifi,
  WifiOff,
  Zap
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:5000';

export default function App() {
  const [match, setMatch] = useState(() => {
    try {
      const saved = localStorage.getItem('krikbuzz_match_snapshot');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [highlights, setHighlights] = useState([]);
  const [wsStatus, setWsStatus] = useState('connecting');
  const [activeTab, setActiveTab] = useState('feed');

  // Auth state
  const [token, setToken] = useState(() => localStorage.getItem('krikbuzz_token') || '');
  const [user, setUser] = useState(() => {
    try {
      const u = localStorage.getItem('krikbuzz_user');
      return u ? JSON.parse(u) : null;
    } catch {
      return null;
    }
  });
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ email: '', password: '', name: '' });
  const [authError, setAuthError] = useState('');

  // Predictions state
  const [predStatus, setPredStatus] = useState('');
  const [myPredictions, setMyPredictions] = useState({});

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatAlert, setChatAlert] = useState('');

  // Ask AI state
  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);

  const fetchMatchAndInitialData = async () => {
    try {
      const [mRes, lRes, sRes] = await Promise.all([
        fetch(`${API_URL}/api/matches`),
        fetch(`${API_URL}/api/matches/demo/leaderboard`),
        fetch(`${API_URL}/api/matches/demo/summary`)
      ]);
      if (mRes.ok) {
        const mData = await mRes.json();
        const demo = mData.matches?.find((m) => m.id === 'demo') || mData.matches?.[0];
        if (demo) {
          setMatch(demo);
          localStorage.setItem('krikbuzz_match_snapshot', JSON.stringify(demo));
        }
      }
      if (lRes.ok) {
        const lData = await lRes.json();
        setLeaderboard(lData.leaderboard || []);
      }
      if (sRes.ok) {
        const sData = await sRes.json();
        setHighlights(sData.highlights || []);
      }
    } catch {
      // Offline fallback uses localStorage snapshot
    }
  };

  useEffect(() => {
    fetchMatchAndInitialData();
  }, []);

  // Auto-reconnecting WebSocket manager
  useEffect(() => {
    let reconnectTimer = null;
    let isMounted = true;

    const connect = () => {
      if (!isMounted) return;
      setWsStatus('connecting');
      const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${lastSeqRef.current}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (isMounted) setWsStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'ball') {
            if (data.seq > lastSeqRef.current) {
              lastSeqRef.current = data.seq;
            }
            setBalls((prev) => {
              if (prev.some((b) => b.seq === data.seq)) return prev;
              return [data, ...prev].slice(0, 100);
            });
            // Refresh match scoreboard
            fetch(`${API_URL}/api/matches`)
              .then((r) => r.json())
              .then((d) => {
                const demo = d.matches?.find((m) => m.id === 'demo');
                if (demo) {
                  setMatch(demo);
                  localStorage.setItem('krikbuzz_match_snapshot', JSON.stringify(demo));
                }
              })
              .catch(() => {});
          } else if (data.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) => (b.seq === data.seq ? { ...b, commentary: data.commentary } : b))
            );
          } else if (data.type === 'chat') {
            setChatMessages((prev) => [...prev.slice(-49), data.message]);
          } else if (data.type === 'leaderboard') {
            setLeaderboard(data.leaderboard || []);
          } else if (data.type === 'summary') {
            setHighlights(data.highlights || []);
          }
        } catch {
          // ignore malformed
        }
      };

      ws.onclose = () => {
        if (!isMounted) return;
        setWsStatus('reconnecting');
        reconnectTimer = setTimeout(connect, 2000);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, []);

  const saveAuth = (newToken, newUser) => {
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('krikbuzz_token', newToken);
    localStorage.setItem('krikbuzz_user', JSON.stringify(newUser));
  };

  const logout = () => {
    setToken('');
    setUser(null);
    localStorage.removeItem('krikbuzz_token');
    localStorage.removeItem('krikbuzz_user');
  };

  const quickLogin = async (email, password) => {
    try {
      const res = await fetch(`${API_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();
      if (res.ok) {
        saveAuth(data.token, data.user);
      }
    } catch {
      // ignore
    }
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
    try {
      const res = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authForm)
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Authentication failed');
        return;
      }
      saveAuth(data.token, data.user);
      setShowAuthModal(false);
    } catch {
      setAuthError('Network error');
    }
  };

  const submitPrediction = async (bucket) => {
    if (!token) {
      setPredStatus('Please login first to predict.');
      return;
    }
    const targetInnings = match?.currentInnings || 1;
    const targetOver = (match?.currentOver || 1) + 1;
    setPredStatus('');
    try {
      const res = await fetch(`${API_URL}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ innings: targetInnings, over: targetOver, bucket })
      });
      const data = await res.json();
      if (!res.ok) {
        setPredStatus(data.error || 'Prediction failed');
        return;
      }
      setMyPredictions((prev) => ({ ...prev, [`${targetInnings}-${targetOver}`]: bucket }));
      setPredStatus(`Locked in "${bucket}" for Over ${targetOver}!`);
    } catch {
      setPredStatus('Network error submitting prediction.');
    }
  };

  const sendChat = async (e) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    if (!token) {
      setChatAlert('Please login to chat.');
      return;
    }
    setChatAlert('');
    try {
      const res = await fetch(`${API_URL}/api/matches/demo/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ text: chatInput })
      });
      const data = await res.json();
      if (!res.ok) {
        setChatAlert(data.error || 'Failed to send message');
        return;
      }
      setChatInput('');
    } catch {
      setChatAlert('Network error sending message.');
    }
  };

  const handleAsk = async (questionText) => {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAskInput(q);
    setAskLoading(true);
    setAskAnswer('');
    try {
      const res = await fetch(`${API_URL}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q })
      });
      const data = await res.json();
      setAskAnswer(data.answer || data.error || 'No answer.');
    } catch {
      setAskAnswer('Network error asking AI.');
    } finally {
      setAskLoading(false);
    }
  };

  const startVoiceAsk = () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setAskAnswer('Voice recognition is not supported in this browser.');
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setListening(false);
      handleAsk(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const triggerAdminAction = async (action) => {
    if (!token) return;
    await fetch(`${API_URL}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ action })
    });
  };

  const getBallBadge = (b) => {
    if (b.isWicket) return { label: 'W', cls: 'bg-rose-600 text-white' };
    if (b.extraType === 'wide') return { label: 'WD', cls: 'bg-amber-500 text-slate-950' };
    if (b.extraType === 'noball') return { label: 'NB', cls: 'bg-amber-500 text-slate-950' };
    if (b.runs === 6) return { label: '6', cls: 'bg-emerald-500 text-slate-950' };
    if (b.runs === 4) return { label: '4', cls: 'bg-sky-500 text-slate-950' };
    return { label: String(b.runs), cls: 'bg-slate-800 text-slate-200' };
  };

  const nextOver = (match?.currentOver || 1) + 1;
  const currentInnings = match?.currentInnings || 1;
  const alreadyPredicted = myPredictions[`${currentInnings}-${nextOver}`];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-20">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto max-w-3xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-6 w-6 text-emerald-400" aria-hidden="true" />
            <span className="font-bold text-lg tracking-tight">Krikbuzz Live</span>
            <span
              className={`ml-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                wsStatus === 'live'
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-amber-500/15 text-amber-400'
              }`}
            >
              {wsStatus === 'live' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              {wsStatus === 'live' ? 'Live' : 'Reconnecting...'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {user ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-300 flex items-center gap-1">
                  <User className="h-3.5 w-3.5 text-emerald-400" />
                  {user.name} ({user.role})
                </span>
                <button
                  onClick={logout}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  Logout
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => quickLogin('fan@krikbuzz.com', 'Fan@123')}
                  className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                >
                  Login as Demo Fan
                </button>
                <button
                  onClick={() => quickLogin('admin@krikbuzz.com', 'Admin@123')}
                  className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs font-medium hover:bg-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                >
                  Login as Demo Admin
                </button>
                <button
                  onClick={() => setShowAuthModal(true)}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800"
                >
                  Sign In
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Scoreboard */}
        <div className="mx-auto max-w-3xl px-4 pb-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 flex items-center justify-between">
            <div>
              <p className="text-xs text-slate-400">{match?.title || 'India vs Australia — T20 Live'}</p>
              <div className="mt-1 flex items-baseline gap-3">
                <span className="text-2xl font-extrabold text-white">
                  {match?.teamA || 'IND'} {match ? `${match.runs}/${match.wickets}` : '0/0'}
                </span>
                <span className="text-sm text-slate-300">
                  ({match?.overs || '0.0'} ov)
                </span>
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs text-slate-400">Innings {currentInnings}</p>
              <p className="text-sm font-semibold text-emerald-400">
                CRR: {match?.runRate ?? '0.00'}
              </p>
            </div>
          </div>
        </div>

        {/* Admin Drawer */}
        {user?.role === 'admin' && (
          <div className="mx-auto max-w-3xl px-4 pb-3">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 flex items-center justify-between">
              <span className="text-xs font-medium text-amber-300 flex items-center gap-1.5">
                <Shield className="h-4 w-4" /> Admin Controls
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => triggerAdminAction('step')}
                  className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                >
                  + Simulate Ball
                </button>
                <button
                  onClick={() => triggerAdminAction('reset')}
                  className="rounded-lg border border-amber-500/40 px-3 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
                >
                  Reset Match
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Navigation Tabs */}
        <nav aria-label="Match Centre Tabs" className="mx-auto max-w-3xl px-4 flex gap-1 border-t border-slate-800/80 pt-2 pb-2 overflow-x-auto">
          {[
            { id: 'feed', label: 'Live Feed', icon: Zap },
            { id: 'predict', label: 'Predictions', icon: Trophy },
            { id: 'chat', label: 'Fan Chat', icon: MessageSquare },
            { id: 'ask', label: 'Ask AI', icon: Sparkles }
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 min-w-[90px] flex items-center justify-center gap-1.5 rounded-lg py-2 px-3 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-3xl px-4 pt-4">
        {activeTab === 'feed' && (
          <section aria-label="Live Ball-by-Ball Feed" className="space-y-3">
            {balls.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center text-sm text-slate-400">
                Waiting for the next delivery...
              </div>
            ) : (
              balls.map((b) => {
                const badge = getBallBadge(b);
                return (
                  <article
                    key={b.seq}
                    className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 flex gap-3 items-start"
                  >
                    <div
                      className={`h-10 w-10 shrink-0 rounded-full flex items-center justify-center font-bold text-sm ${badge.cls}`}
                    >
                      {badge.label}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between text-xs text-slate-400">
                        <span>
                          Over {b.over - 1}.{b.ballInOver} • {b.bowler} to {b.batter}
                        </span>
                        <span>#{b.seq}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-100">
                        {b.commentary || `${b.batter} faces ${b.bowler} (${b.runs} runs)`}
                      </p>
                    </div>
                  </article>
                );
              })
            )}
          </section>
        )}

        {activeTab === 'predict' && (
          <section aria-label="Over Predictions and Leaderboard" className="space-y-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Award className="h-4 w-4 text-emerald-400" />
                Predict Over {nextOver} (Innings {currentInnings})
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Current Over: {match?.currentOver || 1} (locked). Exact match = 10 pts, Adjacent = 3 pts.
              </p>

              <div className="mt-3 grid grid-cols-3 gap-2">
                {['0-5', '6-10', '11+'].map((bucket) => (
                  <button
                    key={bucket}
                    disabled={Boolean(alreadyPredicted)}
                    onClick={() => submitPrediction(bucket)}
                    className={`rounded-lg py-2.5 text-sm font-bold border transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      alreadyPredicted === bucket
                        ? 'bg-emerald-600 border-emerald-500 text-white'
                        : 'bg-slate-800 border-slate-700 hover:bg-slate-700 disabled:opacity-50'
                    }`}
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>
              {predStatus && (
                <p className="mt-2 text-xs text-emerald-400">{predStatus}</p>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <h3 className="text-sm font-semibold text-white mb-3">Live Leaderboard</h3>
              {leaderboard.length === 0 ? (
                <p className="text-xs text-slate-400">No predictions scored yet.</p>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {leaderboard.map((entry, idx) => (
                    <li key={entry.userId} className="py-2 flex items-center justify-between text-sm">
                      <span className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-400 w-5">#{idx + 1}</span>
                        <span className="font-medium text-slate-100">{entry.name}</span>
                      </span>
                      <span className="font-bold text-emerald-400">{entry.points} pts</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {activeTab === 'chat' && (
          <section aria-label="Fan Chat" className="space-y-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 h-80 overflow-y-auto space-y-2">
              {chatMessages.length === 0 ? (
                <p className="text-xs text-slate-400 text-center mt-24">
                  No messages yet. Say hello to fellow fans!
                </p>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="text-sm">
                    <span className="font-semibold text-emerald-400">{m.userName}: </span>
                    <span className="text-slate-200">{m.text}</span>
                  </div>
                ))
              )}
            </div>

            {chatAlert && (
              <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {chatAlert}
              </div>
            )}

            <form onSubmit={sendChat} className="flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Cheer for your team..."
                aria-label="Chat message"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="submit"
                aria-label="Send chat message"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 flex items-center gap-1"
              >
                <Send className="h-4 w-4" /> Send
              </button>
            </form>
          </section>
        )}

        {activeTab === 'ask' && (
          <section aria-label="Ask the Match AI" className="space-y-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-400" /> Ask the Match (Grounded AI)
              </h2>

              <div className="flex flex-wrap gap-1.5">
                {[
                  'Who is the top scorer?',
                  'Best bowler so far?',
                  'What is the current run rate?'
                ].map((q) => (
                  <button
                    key={q}
                    onClick={() => handleAsk(q)}
                    className="rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-300 hover:bg-slate-700"
                  >
                    {q}
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  placeholder="Ask about scores, batters, or bowlers..."
                  aria-label="Ask the match question"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={startVoiceAsk}
                  aria-label="Voice Ask"
                  className={`rounded-lg border px-3 py-2 text-sm ${
                    listening
                      ? 'border-rose-500 bg-rose-500/20 text-rose-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => handleAsk()}
                  disabled={askLoading}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {askLoading ? '...' : 'Ask'}
                </button>
              </div>

              {askAnswer && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-100">
                  {askAnswer}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <h3 className="text-sm font-semibold text-white mb-2">Innings Highlights</h3>
              <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300">
                {highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </main>

      {/* Auth Modal */}
      {showAuthModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">{authMode === 'login' ? 'Sign In' : 'Create Account'}</h2>
              <button onClick={() => setShowAuthModal(false)} className="text-xs text-slate-400 hover:text-white">
                Close
              </button>
            </div>
            {authError && <p className="text-xs text-rose-400">{authError}</p>}
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === 'signup' && (
                <input
                  type="text"
                  required
                  placeholder="Full Name"
                  value={authForm.name}
                  onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                />
              )}
              <input
                type="email"
                required
                placeholder="Email"
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
              <input
                type="password"
                required
                placeholder="Password"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="w-full rounded-lg bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
              >
                {authMode === 'login' ? 'Sign In' : 'Sign Up'}
              </button>
            </form>
            <button
              onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}
              className="w-full text-center text-xs text-emerald-400 hover:underline"
            >
              {authMode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
