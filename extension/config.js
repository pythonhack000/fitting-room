// Where the extension finds its server. The token only tells the server the call comes from this extension;
// it ships inside the extension, so it is not a secret. The Clothsy key and the credit guard (reserve,
// daily share per install and per network) live on the server side. Local runs: npm run dev and point
// serverUrl at http://127.0.0.1:8787 with appToken 'dev-token'.
export const CONFIG = {
  serverUrl: 'https://fitting-room.pythonhack000.workers.dev',
  appToken: 'f5365144250f13195e279fb0c1ae666c192f91b17f88b2af',
}
