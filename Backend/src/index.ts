import { app } from './app.js';
import { env } from './env.js';
import { generateDueDfInvoices } from './modules/df/df.routes.js';

app.listen(env.port, () => {
  console.log(`Server listening on port ${env.port}`);
});

// Weekly Direct Fulfilment invoices are created on Saturday. Check regularly so a week is invoiced even if nobody opens the page.
const createWeeklyInvoices = () => {
  generateDueDfInvoices().catch((err) => console.error('Could not create weekly DF invoices', err));
};
createWeeklyInvoices();
setInterval(createWeeklyInvoices, 60 * 60 * 1000).unref();
