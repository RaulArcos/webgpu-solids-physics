import { createServer } from 'node:http';
import { RELAY_PATH } from './protocol.ts';
import { attachRelay } from './relay.ts';

/**
 * The relay on its own, for when the lake is hosted as static files. Set PORT to change it, and
 * ORIGINS to a comma separated list of the pages that may connect.
 */
const port = Number(process.env.PORT ?? 5197);

const server = createServer((_request, response) => response.end('Lake relay is running\n'));
attachRelay(server, { origins: process.env.ORIGINS?.split(',') });
server.on('upgrade', (request, stream) => {
  if (!request.url?.split('?')[0]?.endsWith(RELAY_PATH)) stream.destroy();
});
server.listen(port, () => console.log(`Lake relay on port ${port}`));
