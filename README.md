# DA AFK ERP

DA AFK ERP manages Amazon orders for DA AFK Ventures. It covers items, vendors, sales orders, purchase orders, warehouse receipts, payments, and Direct Fulfilment (DF).

The application has two parts:

- **Frontend**: React, TypeScript, and Vite. It runs at `http://localhost:5173`.
- **Backend**: Express, TypeScript, Prisma, and PostgreSQL. It runs at `http://localhost:5006`.

The frontend forwards `/api` requests to the backend.

## Features

### Purchase orders

- Manage items, including each SKU and its Master SKU.
- See which vendors supply a Master SKU and which styles they make.
- Upload and manage sales orders.
- Assign sales order items to vendors.
- Use Pre Purchase Orders so vendors can accept or partly accept requested quantities. If a vendor accepts only part of the quantity, the remaining quantity can be assigned to another vendor. An admin can turn this step off in **Settings**. When it is off, purchase orders are created automatically after segregation.
- Raise vendor purchase orders after a sales order is confirmed.
- Let vendors dispatch purchase orders. Dispatching creates an invoice that the warehouse manager and the vendor can download.
- Record inward goods receipts (GRN) and list quantities that arrived short.
- Record outward goods from the AFK warehouse to Cocoblue.
- Track warehouse stock, vendor stock, and vendor payments.

### Direct Fulfilment

In Direct Fulfilment, the vendor sends the customer's order directly to the customer through Amazon Cocoblue. These goods do not pass through the Cocoblue warehouse on the way to the customer. AFK handles finance and vendor invoices.

- The vendor creates a daily delivery challan for each pickup. The challan is confirmed when it is created, because the pickup boy has confirmed the pickup. There is no GRN step.
- On the challan form, each item is listed by its SKU. Searching by Master SKU shows all the SKUs under that Master SKU.
- Every Saturday, a weekly invoice is created for the vendor's challans from Sunday through Saturday.
- The vendor can download challans and weekly invoices.
- A returned item first reaches the Cocoblue warehouse.
- A usable return stays at Cocoblue for the next order, and the vendor is still paid for it.
- A damaged return goes from Cocoblue to the AFK warehouse and then to the vendor. Its amount is deducted from the next payment.

Vendors, Accounts users, and other staff can switch between the **PO** and **DF** views with the switch at the top of the page, next to the theme control. The sidebar and pages change with the selected view, and a loading screen appears while the view changes. Staff other than warehouse and Accounts users have Direct Fulfilment pages in the sidebar.

Generated dispatch invoices are stored in `Dispatch_Invoice`. DF challans and weekly invoices are stored in `Dispatch_Invoice/DF`.

## User roles

| Role | Access |
|---|---|
| Admin | Full access, including settings and user management. Finance is view-only: outstanding amounts and recorded payments. |
| Sales | Sales orders and related operations |
| Purchase | Purchasing, vendor orders, and DF returns |
| Warehouse | Inward GRN, GRN shortages, outward GRN, and warehouse stock. The warehouse user creates outward GRNs. An admin can view outward records. |
| Accounts | A dedicated Accounts view, and the only role that can record vendor payments. PO: Finance and purchase orders, with payment after GRN. DF: invoices, damaged returns, and DF payments. The PO / DF switch changes that view. |
| Vendor | Its own purchase orders, dispatches, payments, stock, and Direct Fulfilment records |

When the database has no users, the login page lets you create the first admin account. After that, only an admin can add users.

## Project structure

```text
ERP/
├── Backend/
│   ├── prisma/              Database schema and migrations
│   ├── scripts/             Database and checking scripts
│   └── src/
│       ├── modules/         API routes, including Direct Fulfilment
│       └── shared/          Shared logic and PDF generation
├── Frontend/
│   ├── public/              Logos and startup screen styles
│   └── src/
│       ├── components/
│       ├── pages/
│       └── styles/
├── Dispatch_Invoice/        Generated dispatch invoices and DF documents
└── README.md
```

## Requirements

- Node.js 22 or later
- npm
- PostgreSQL

## Setup

### 1. Install dependencies

```powershell
cd Backend
npm install

cd ../Frontend
npm install
```

### 2. Configure the backend

Create `Backend/.env` with these settings. Replace the placeholder values with your own database connection and a private JWT secret.

```env
NODE_ENV=development
PORT=5006
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/DATABASE_NAME"
JWT_SECRET=replace-with-a-private-secret
JWT_EXPIRES_IN=7d
CLIENT_URL=http://localhost:5173
```

Keep `Backend/.env` out of version control.

### 3. Prepare the database

Create the PostgreSQL database named in `DATABASE_URL`. Then, from the `Backend` folder, generate the Prisma client and apply the migrations:

```powershell
npx prisma generate
npx prisma migrate deploy
```

If `prisma migrate deploy` reports that the database is not empty and has no migration history (P3005), the existing database has to be baselined before migrations can be recorded. Apply new migration files to that database carefully, and keep a backup first.

### 4. Start the application

Start the backend from `Backend`:

```powershell
npm run dev
```

Start the frontend in another terminal from `Frontend`:

```powershell
npm run dev
```

Open `http://localhost:5173`. On a new database, create the first admin account from the login page.

The backend health check is available at `http://localhost:5006/api/health`.

## Other commands

Backend, from `Backend`:

```powershell
npm run build
npm start
```

Frontend, from `Frontend`:

```powershell
npm run build
npm run lint
npm run preview
```
