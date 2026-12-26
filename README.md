# DA AFK ERP

DA AFK ERP manages Amazon orders for DA AFK Ventures. It covers purchase orders, the AFK warehouse, vendor payments, and Direct Fulfilment (DF).

The application has two parts:

- **Frontend**: React, TypeScript, and Vite. It runs at `http://localhost:5173`.
- **Backend**: Express, TypeScript, Prisma, and PostgreSQL. It runs at `http://localhost:5006`.

The frontend forwards `/api` requests to the backend.

Vendors, Accounts users, and other staff can switch between the **PO** and **DF** views with the switch at the top of the page, next to the theme control. The sidebar and pages change with the selected view, and a loading screen appears while the view changes.

Items, Master SKUs, Vendors, Master data, and Warehouse stock are shared. In the DF view, staff can open those same pages from the sidebar.

## Features

### Purchase orders

- See the PO overview: items, active vendors, sales orders, units ordered, outstanding units by stage, and the open orders pipeline.
- Manage items, including each SKU and its Master SKU. Items can be added one by one or uploaded in bulk, and upload history is kept.
- See which vendors supply a Master SKU and which styles they make.
- Keep shared lists in Master data, such as categories, sizes, colours, brands, and vendor details.
- Upload and manage sales orders.
- Assign sales order items to vendors.
- Use Pre Purchase Orders so vendors can accept or partly accept requested quantities. If a vendor accepts only part of the quantity, the remaining quantity can be assigned to another vendor. An admin can turn this step off in **Settings**. When it is off, purchase orders are created automatically after segregation.
- Raise vendor purchase orders after a sales order is confirmed.
- Let vendors dispatch purchase orders. Dispatching creates an invoice that the warehouse manager and the vendor can download.
- Record inward goods receipts (GRN), review the inward report, and list quantities that arrived short.
- Record outward goods from the AFK warehouse to Cocoblue.
- Track AFK warehouse stock, vendor stock, and vendor payments. Accounts records a payment with its UTR.

### Direct Fulfilment

In Direct Fulfilment, the vendor sends the customer's order for Amazon Cocoblue. AFK handles challans, invoices, returns, and vendor payments.

DF has two order types:

- **Centralised Orders**: Admin uploads the order file. Each SKU goes to the vendor with the best profit, then TAT, then stock. The vendor accepts the order and sends the goods. The AFK warehouse counts and accepts the quantity on **Centralised Receiving**, then labels and ships. After the warehouse accepts the goods, the vendor uploads a seal or signature and can download the challan.
- **Self-Shipped Orders**: The vendor uploads the Self-Shipped sheet as Excel or CSV. The order ID is taken from Reference Code, and a challan is created for that file. The vendor uploads a seal or signature, then downloads the challan. Admin uploads the Amazon orders file as Excel or CSV. Verification matches Order ID, Tracking ID, SKU or ASIN, and Item Quantity. Over-pieced orders stay on the challan with a remark. A Self-Shipped challan can be invoiced only when every item on it is verified. Admin can open each uploaded Amazon orders file, see its orders, and download the original file when it was kept.

Other DF pages:

- **DF overview** shows challans, invoices, returns, and payments.
- **Inward report** lists units the AFK warehouse accepted on Centralised orders.
- **Invoices**: the vendor ticks ready challans and uploads one invoice for them. Each invoice gets a unique invoice ID. Centralised and Self-Shipped invoices can be viewed separately or together.
- **Return**: a damaged return goes from the Cocoblue warehouse to the AFK warehouse and then to the vendor. Its amount is deducted from the next payment.
- **Finance**: Accounts pays vendors invoice by invoice. Admin and the vendor can see invoiced, paid, deducted, and outstanding amounts.

Generated dispatch invoices are stored in `Dispatch_Invoice`. DF challans, invoices, seals, and Self-Shipped Amazon files are stored in `Dispatch_Invoice/DF`.

## User roles

| Role | Access |
|---|---|
| Admin | Full access, including settings and user management. Uploads Centralised order files and Amazon Self-Shipped verification files. Finance is view-only: outstanding amounts and recorded payments. |
| Sales | Sales orders and related operations, and the DF pages for staff. |
| Purchase | Purchasing, vendor orders, and DF returns. |
| Warehouse | PO: Inward GRN, GRN shortages, outward GRN, and warehouse stock. DF: Centralised Receiving and the Centralised inward report. The warehouse user creates outward GRNs and accepts Centralised goods. An admin can view those records. |
| Accounts | A dedicated Accounts view, and the only role that can record vendor payments. PO: Finance and purchase orders, with payment after GRN. DF: invoices, damaged returns, and DF payments. The PO / DF switch changes that view. |
| Vendor | Its own purchase orders, dispatches, payments, stock, and Direct Fulfilment records, including Centralised Orders, Self-Shipped Orders, invoices, returns, and payments. |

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
