import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import prisma from './db.js';
import authRoutes from './routes/auth.js';
import matchRoutes from './routes/matches.js';
import { initWebSocketHub } from './services/wsHub.js';
import { startDemoSimulator } from './services/simulator.js';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/matches', matchRoutes);

async function seedDatabase() {
  const adminHash = await bcrypt.hash('Admin@123', 10);
  await prisma.user.upsert({
    where: { email: 'admin@krikbuzz.com' },
    update: {},
    create: {
      email: 'admin@krikbuzz.com',
      passwordHash: adminHash,
      name: 'Demo Admin',
      role: 'admin'
    }
  });

  const fanHash = await bcrypt.hash('Fan@123', 10);
  await prisma.user.upsert({
    where: { email: 'fan@krikbuzz.com' },
    update: {},
    create: {
      email: 'fan@krikbuzz.com',
      passwordHash: fanHash,
      name: 'Demo Fan',
      role: 'fan'
    }
  });

  await prisma.match.upsert({
    where: { id: 'demo' },
    update: {},
    create: {
      id: 'demo',
      title: 'India vs Australia — T20 Live',
      teamA: 'IND',
      teamB: 'AUS',
      status: 'live'
    }
  });
}

const PORT = Number(process.env.PORT || 5000);
const server = http.createServer(app);
initWebSocketHub(server);

seedDatabase()
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Krikbuzz Live server running on http://localhost:${PORT}`);
      startDemoSimulator();
    });
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
