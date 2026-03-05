const express = require('express');
const morgan = require('morgan');
const path = require('path');
const { migrate, healthCheck } = require('./db');
const submitRouter = require('./routes/submit');
const feedRouter = require('./routes/feed');

const PORT = process.env.PORT || 3000;
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const NODE_ENV = process.env.NODE_ENV || 'development';

const app = express();

app.use(morgan(NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'views')));

app.use('/', submitRouter);
app.use('/', feedRouter);

// TODO: remove before prod
//app.get('/debug', (req, res) => {
//  const SENSITIVE = /secret|password|token|key|dsn|url|auth|credential/i;
//  const safe = Object.fromEntries(
//    Object.entries(process.env).map(([k, v]) =>
//      [k, SENSITIVE.test(k) ? '[REDACTED]' : v]
//    )
//  );
//  res.json({ env: safe });
//});

app.get('/health', async (req, res) => {
  try {
    await healthCheck();
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

async function start() {
  const MAX_RETRIES = 10;
  const RETRY_DELAY_MS = 2000;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await migrate();
      break;
    } catch (err) {
      const msg = err?.message || err?.code || String(err);
      console.error(`Migration attempt ${attempt}/${MAX_RETRIES} failed: ${msg}`);
      if (attempt === MAX_RETRIES) {
        console.error(err);
        process.exit(1);
      }
      console.log(`Retrying in ${RETRY_DELAY_MS / 1000}s…`);
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }

  const server = app.listen(PORT, () => {
    console.log(`AnonPulse running on port ${PORT} [${NODE_ENV}]`);
  });

  function shutdown(signal) {
    console.log(`${signal} received — shutting down`);
    server.close(() => {
      console.log('HTTP server closed');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start();
