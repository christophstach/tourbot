/**
 * The chat model, on Cloudflare Workers AI (free: 10,000 neurons/day).
 * One reply costs roughly 10 neurons, so about 1,000 messages a day stay free.
 * Swap the ID here to try another model from the Workers AI catalog.
 */
export const MODEL = "@cf/google/gemma-4-26b-a4b-it"
