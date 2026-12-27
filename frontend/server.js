import { createApp } from './app.js';

const port = Number(process.env.PORT || 8765);
// Without PORT this is a local run: stay off the network.
const host = process.env.PORT ? undefined : '127.0.0.1';
const backendUrl = process.env.BACKEND_URL || 'http://127.0.0.1:3001';

createApp({ backendUrl, authUrl: process.env.NEON_AUTH_URL }).listen(port, host, () => console.log(`frontend on port ${port}, API at ${backendUrl}`));
