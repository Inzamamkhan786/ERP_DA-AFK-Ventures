import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { BackLink } from '../components/BackLink';
import { formatDateTime } from '../lib/dates';
import type { ItemUpload } from '../lib/types';
import { UploadItems } from '../components/UploadItems';

export function ItemUploadView() {
  const { id } = useParams();
  const [upload, setUpload] = useState<ItemUpload | null>(null);

  return (
    <>
      <BackLink to="/items?tab=history">History</BackLink>
      <header className="page-head tone-blue">
        <h1>{upload ? (upload.isManual ? 'Manual entry' : upload.fileName) : 'Upload'}</h1>
        <p>{upload ? `${formatDateTime(upload.createdAt)} · ${upload.createdBy?.name ?? 'unknown'}` : ''}</p>
      </header>
      <UploadItems key={id} id={id!} onLoaded={setUpload} />
    </>
  );
}
