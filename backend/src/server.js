import { createApp } from './app.js';
import { createMarket } from './market.js';
import { createModel } from './openai.js';

const { NEON_AUTH_URL: authUrl, NEON_DATA_API_URL: dataApiUrl, OPENAI_API_KEY: apiKey, ALPHA_VANTAGE_API_KEY: priceKey } = process.env;
if (!authUrl || !dataApiUrl) {
  console.error('NEON_AUTH_URL and NEON_DATA_API_URL must be set (see .env.example)');
  process.exit(1);
}

const port = Number(process.env.PORT || 3001);
// Without PORT this is a local run: stay off the network.
const host = process.env.PORT ? undefined : '127.0.0.1';
// Without an OpenAI key the site works and the agents stay off.
const agents = { ask: apiKey ? createModel({ apiKey }) : null, market: createMarket({ priceKey }) };

createApp({ authUrl, dataApiUrl, agents }).listen(port, host, () => console.log(`backend on port ${port}, agents ${apiKey ? 'on' : 'off'}`));
