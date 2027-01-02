import { createStatelessWebHandler } from "./transports/web-handler.js";
import { VenueService } from "./venues/index.js";

const venues = new VenueService();
const handler = createStatelessWebHandler(venues);

export default {
  async fetch(request: Request): Promise<Response> {
    return handler(request);
  },
};
