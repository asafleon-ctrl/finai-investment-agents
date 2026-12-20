import { createApp } from './app.js';

const { NEON_AUTH_URL: authUrl, NEON_DATA_API_URL: dataApiUrl } = process.env;
if (!authUrl || !dataApiUrl) {
  console.error('NEON_AUTH_URL and NEON_DATA_API_URL must be set (see .env.example)');
  process.exit(1);
}

const port = Number(process.env.PORT || 3001);
// Without PORT this is a local run: stay off the network.
const host = process.env.PORT ? undefined : '127.0.0.1';

createApp({ authUrl, dataApiUrl }).listen(port, host, () => console.log(`backend on port ${port}`));
