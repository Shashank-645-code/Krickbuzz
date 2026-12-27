# Krikbuzz Live — Architecture

```
+-------------------+       HTTP / WS        +------------------------+
|  React PWA Client | <====================> |  Express + ws Server   |
|  (Vite + Tailwind)|                        |  - Auth / RBAC         |
|  - lastSeq ref    |                        |  - Simulator (3s loop) |
|  - Offline SW     |                        |  - Rate Limit & Mod    |
+-------------------+                        +-----------+------------+
                                                         |
                                    +--------------------+--------------------+
                                    |                                         |
                           +--------v---------+                     +---------v--------+
                           |  Prisma ORM      |                     |  Redis Pub/Sub   |
                           |  (PostgreSQL)   |                     |  (Optional G1)   |
                           +------------------+                     +------------------+
```

## Database Schema Overview
- **User**: `id`, `email` (unique), `passwordHash`, `name`, `role` (`fan` | `admin`)
- **Match**: `id`, `title`, `teamA`, `teamB`, `status`, `currentInnings`, `currentOver`, `runs`, `wickets`, `legalBalls`
- **Ball**: `id`, `matchId`, `seq` (unique per `matchId`), `innings`, `over`, `ballInOver`, `runs`, `extraRuns`, `extraType`, `isLegal`, `isWicket`, `batter`, `bowler`, `commentary`
- **Prediction**: `id`, `matchId`, `userId`, `innings`, `over`, `bucket`, `points` (`@@unique([matchId, userId, innings, over])`)
- **ChatMessage**: `id`, `matchId`, `userId`, `userName`, `text`, `createdAt`

## Walkthrough Questions

### 1. How a reconnecting fan receives every missed ball in order without gaps or duplicates
When a client connects to `/ws?matchId=demo&since=<lastSeq>`, the server immediately attaches the socket to the match room in `"replaying"` state with an empty `liveBuffer = []`. While in `"replaying"` state, any live ball broadcast to the room is appended to `liveBuffer` instead of being sent immediately. The server queries the database for all balls with `seq > since` ordered strictly ascending by `seq`, streams them to the socket, tracks `lastSentSeq`, and then flushes `liveBuffer` for any balls with `seq > lastSentSeq` in ascending order before switching the socket to `"live"` state. On the client, `lastSeq` is stored in a React `useRef` and duplicate `seq` numbers are ignored.

### 2. How the system prevents the LLM from hallucinating statistics in "Ask the match"
The LLM is never asked to compute statistics or read raw ball logs. Instead, `aggregateMatchStats()` deterministically computes `matchScore`, `wickets`, `overs`, `runRate`, `batters`, `bowlers`, and `overTotals` from all stored `Ball` rows. Only this verified JSON object and the user's question are passed to the LLM at `temperature: 0` with a strict system prompt instructing it to answer solely from `MATCH_DATA` or reply `"I cannot answer that from the available match data."`

### 3. What breaks first at 100,000 concurrent fans and how Redis Pub/Sub + sorted-set replay caches scale it horizontally
At 100,000 concurrent WebSocket connections, a single Node.js process hits OS file-descriptor limits, event-loop saturation during JSON serialization/fanout, and database connection pool exhaustion when thousands of reconnecting clients query `Ball` simultaneously. To scale horizontally:
1. Run multiple stateless server instances behind a sticky/WebSocket-capable load balancer, connected via **Redis Pub/Sub** (`REDIS_URL`) so a ball emitted on one instance fans out to all instances.
2. Cache recent balls in a **Redis Sorted Set** (`ZADD match:<id>:balls <seq> <json>`) so reconnect replays (`ZRANGEBYSCORE`) are served from memory in sub-millisecond time without hitting PostgreSQL.

## Design trade-offs

- **PostgreSQL and Prisma** keep match, ball and prediction data in one relational store. Replay queries are ordered by sequence number, which keeps the implementation simple at the cost of database load during reconnect bursts.
- **In-process WebSocket rooms** provide immediate local fanout. Optional Redis Pub/Sub forwards events between instances. Redis sorted-set replay caching described above is a scaling proposal and is not implemented.
- **The demo simulator** runs on a timer in the server process. Running multiple simulator instances would require coordination to avoid competing writes.
- **AI fallback** keeps commentary available when an LLM key is absent or a request fails. Deterministic output is less varied than model-generated commentary.
- **Broadcast before persistence** reduces perceived latency but a failed write can leave a client with a delivery that is absent from a later replay.