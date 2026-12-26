import express from 'express';
import cors from 'cors';
import { env } from './env.js';
import { errorHandler, notFoundHandler } from './shared/middleware.js';
import { announceChanges, eventsRouter } from './shared/realtime.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { vendorsRouter } from './modules/vendors/vendors.routes.js';
import { categoriesRouter, marketplacesRouter, poChannelsRouter, itemOptionsRouter } from './modules/lookups/lookups.routes.js';
import { productsRouter } from './modules/products/products.routes.js';
import { purchaseOrdersRouter } from './modules/purchase-orders/purchase-orders.routes.js';
import { vendorPosRouter } from './modules/vendor-pos/vendor-pos.routes.js';
import { vendorStockRouter } from './modules/vendor-stock/vendor-stock.routes.js';
import { vendorAnalyticsRouter } from './modules/vendor-analytics/vendor-analytics.routes.js';
import { dispatchesRouter } from './modules/dispatches/dispatches.routes.js';
import { grnShortagesRouter } from './modules/grn-shortages/grn-shortages.routes.js';
import { outwardsRouter } from './modules/outwards/outwards.routes.js';
import { warehouseStockRouter } from './modules/warehouse-stock/warehouse-stock.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { segregationRouter } from './modules/segregation/segregation.routes.js';
import { settingsRouter } from './modules/settings/settings.routes.js';
import { dfRouter } from './modules/df/df.routes.js';
import { centralRouter } from './modules/df/central.routes.js';
import { inwardReportRouter } from './modules/inward-report/inward-report.routes.js';

export const app = express();

app.use(cors({ origin: env.clientUrl }));
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// live updates: any successful change under /api pings every open browser to reload its data
app.use('/api', announceChanges);
app.use('/api/events', eventsRouter);

app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/vendors', vendorsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/marketplaces', marketplacesRouter);
app.use('/api/po-channels', poChannelsRouter);
app.use('/api/item-options', itemOptionsRouter);
app.use('/api/products', productsRouter);
app.use('/api/purchase-orders', purchaseOrdersRouter);
app.use('/api/vendor-pos', vendorPosRouter);
app.use('/api/vendor-stock', vendorStockRouter);
app.use('/api/vendor-analytics', vendorAnalyticsRouter);
app.use('/api/dispatches', dispatchesRouter);
app.use('/api/grn-shortages', grnShortagesRouter);
app.use('/api/outwards', outwardsRouter);
app.use('/api/warehouse-stock', warehouseStockRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/segregation', segregationRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/df', dfRouter);
app.use('/api/df-central', centralRouter);
app.use('/api/inward-report', inwardReportRouter);

app.use(notFoundHandler);
app.use(errorHandler);
