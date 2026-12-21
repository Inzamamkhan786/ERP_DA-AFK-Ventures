import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, downloadFile, uploadFile } from '../lib/api';
import { FileDrop } from '../components/FileDrop';
import { ItemForm } from '../components/ItemForm';
import { ItemHistoryList } from '../components/ItemHistoryList';
import { UploadItems } from '../components/UploadItems';
import { BackLink } from '../components/BackLink';

const headings = { add: 'Add SKU', bulk: 'Bulk upload', history: 'Item history', all: 'Items' };

export function Items() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  const mode = tab === 'add' || tab === 'bulk' || tab === 'history' ? tab : 'all';
  return (
    <>
      {mode !== 'all' && <BackLink to="/items">All items</BackLink>}
      <header className="catalog-heading">
        <h1>{headings[mode]}</h1>
        {mode === 'all' && (
          <>
            <Link className="catalog-history" to="?tab=history">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 11a9 9 0 1 1 2.3 7M3 5v6h6M12 7v5l3 2" />
              </svg>
              History
            </Link>
            <div className="catalog-actions">
              <Link className="btn btn-quiet" to="?tab=bulk">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V3M6 9l6-6 6 6M4 15v5h16v-5" />
                </svg>
                Bulk upload
              </Link>
              <Link className="btn" to="?tab=add">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 4v16M4 12h16" />
                </svg>
                Add SKU
              </Link>
            </div>
          </>
        )}
      </header>
      {mode === 'all' && <UploadItems />}
      {mode === 'history' && <ItemHistoryList />}
      {(mode === 'add' || mode === 'bulk') && <ItemEntry key={mode} mode={mode} />}
    </>
  );
}

interface SkuImportReport {
  uploadId?: string;
  created: number;
  updated: number;
  importedRows: number;
  skipped: number;
  skippedRows: { rowNumber: number; sku: string | null; reason: string }[];
  unknownVendors: string[];
  missingRates: string[];
  createdVendors?: string[];
}

function ImportResult({ report }: { report: SkuImportReport }) {
  const { uploadId, created, updated, importedRows, skipped, skippedRows, unknownVendors, missingRates, createdVendors = [] } = report;
  const total = importedRows + skipped;
  return (
    <section className="card sku-import-result" aria-label="Import result">
      <div className="sku-import-summary">
        <div role={importedRows ? 'status' : 'alert'}>
          <strong>{importedRows ? `${importedRows} of ${total} ${total === 1 ? 'row' : 'rows'} imported` : 'No rows imported'}</strong>
          <p className="muted">
            {importedRows > 0 && `${created} new ${created === 1 ? 'SKU' : 'SKUs'} · ${updated} updated`}
            {skipped > 0 && `${importedRows ? ' · ' : ''}${skipped} ${skipped === 1 ? 'row' : 'rows'} skipped`}
          </p>
        </div>
        {uploadId && <Link to={`/items/history/${uploadId}`}>View imported items →</Link>}
      </div>
      {skipped > 0 && (
        <div className="sku-import-issues">
          <p>Correct the skipped {skipped === 1 ? 'row' : 'rows'} and upload again.</p>
          <ul aria-label="Skipped rows" tabIndex={skipped > 4 ? 0 : undefined}>
            {skippedRows.map(({ rowNumber, sku, reason }) => (
              <li key={rowNumber}>
                <strong>Row {rowNumber}</strong>
                <span>{sku && <b>{sku} · </b>}{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!createdVendors.length && (
        <div className="sku-import-issues">
          <p>New warehouses added to Vendors — {createdVendors.join(', ')}. Add phone/login under Vendors if they need portal access.</p>
        </div>
      )}
      {!!missingRates.length && (
        <div className="sku-import-issues">
          <p>Matched warehouse rates were saved. Missing vendor prices — {missingRates.join(', ')}</p>
        </div>
      )}
      {!!unknownVendors.length && (
        <div className="sku-import-issues">
          <p>Unknown vendors — {unknownVendors.join(', ')}</p>
        </div>
      )}
    </section>
  );
}

function ItemEntry({ mode }: { mode: 'add' | 'bulk' }) {
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [report, setReport] = useState<SkuImportReport | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError('');
    setReport(null);
    try {
      setReport(await uploadFile<SkuImportReport>('/products/import', file));
      return true;
    } catch (e) {
      const failed = e instanceof ApiError ? e.payload as SkuImportReport | undefined : undefined;
      if (failed?.skippedRows?.length) setReport(failed);
      else setError(e instanceof Error ? e.message : 'Upload failed');
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && <div className="alert" role="alert" style={{ marginBottom: 18, overflowWrap: 'anywhere' }}>{error}</div>}
      {ok && <div className="alert alert-ok" style={{ marginBottom: 18 }}>{ok}</div>}

      {mode === 'add' && (
        <ItemForm
          key={formKey}
          onDone={() => {
            setFormKey((k) => k + 1);
            setOk('SKU added.');
          }}
        />
      )}

      {mode === 'bulk' && (
        <>
          {report && <ImportResult report={report} />}
          <div className="catalog-template">
            <button
              className="btn btn-quiet"
              onClick={() => downloadFile('/products/sample', 'sku-sample-sheet.xlsx').catch((e) => setError(e.message))}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
              </svg>
              Download sample sheet
            </button>
          </div>
          <FileDrop
            title="Upload SKU sheet"
            hint="Valid rows will import. Every row needs a SKU. Marketplace defaults to Amazon. Vendor columns match the warehouse name (e.g. Krishnam, Glowworld). ASIN is required for Amazon items."
            busy={busy}
            onPick={(file) => {
              setError('');
              if (file) setReport(null);
            }}
            onSubmit={upload}
            submitLabel="Import"
          />
        </>
      )}
    </>
  );
}
