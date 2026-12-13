import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FileCheck2, Upload, X } from 'lucide-react';
import { ApiError, type ApiClient } from '../api/client';
import { documentUrl } from '../validation/workflowSchemas';
import { Field } from './ui';

const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILES = '.pdf,.png,.jpg,.jpeg';
const FILE_LIMIT = 'The maximum file size is 10 MB.';

interface UploadedDocument {
  url: string;
  filename: string;
}

export function useComplianceUploads() {
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const setUploading = useCallback((id: string, uploading: boolean) => {
    setPending((old) => {
      if (old.has(id) === uploading) return old;
      const next = new Set(old);
      if (uploading) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return { isUploading: pending.size > 0, setUploading };
}

interface Props {
  api: ApiClient;
  label: string;
  name?: string;
  value?: string;
  error?: string;
  disabled?: boolean;
  onChange?: (url: string) => void;
  onUploading: (id: string, uploading: boolean) => void;
}

export function ComplianceUpload({ api, label, name, value, error, disabled, onChange, onUploading }: Props) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [localUrl, setLocalUrl] = useState('');
  const [uploaded, setUploaded] = useState<UploadedDocument>();
  const [uploadError, setUploadError] = useState('');
  const [busy, setBusy] = useState(false);
  const url = value ?? localUrl;
  const linkedDocument = uploaded?.url === url ? uploaded : undefined;
  const message = uploadError || error;

  useEffect(() => () => {
    if (request.current) {
      request.current.abort();
      request.current = null;
      onUploading(id, false);
    }
  }, [id, onUploading]);

  function changeUrl(next: string) {
    if (value === undefined) setLocalUrl(next);
    onChange?.(next);
  }

  async function upload(files: FileList | null) {
    if (!files?.length || disabled || request.current) return;
    if (files.length !== 1) { setUploadError('Choose one document at a time.'); return; }
    const file = files[0];
    if (!/\.(pdf|png|jpe?g)$/i.test(file.name)) { setUploadError('Choose a PDF, PNG, or JPG file.'); return; }
    if (file.size > MAX_BYTES) { setUploadError(FILE_LIMIT); return; }

    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setUploadError('');
    onUploading(id, true);
    const form = new FormData();
    form.append('file', file);
    try {
      const result = await api.request<UploadedDocument>('/uploads/compliance', {
        method: 'POST', body: form, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      changeUrl(result.url);
      setUploaded(result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setUploadError(cause instanceof ApiError && cause.status === 413 ? FILE_LIMIT
          : cause instanceof Error ? cause.message : 'The document could not be uploaded.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        onUploading(id, false);
      }
    }
  }

  return <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
    <legend className="text-sm font-semibold text-slate-800">{label}</legend>
    {name && <input type="hidden" name={name} value={url} />}
    <input type="file" ref={picker} hidden accept={ACCEPTED_FILES} aria-label={`Upload ${label.toLowerCase()}`}
      onChange={(event) => { void upload(event.currentTarget.files); event.currentTarget.value = ''; }} />
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white p-2.5"
      onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
        event.preventDefault(); void upload(event.dataTransfer.files);
      }}>
      <button type="button" className="btn secondary small" disabled={busy}
        aria-label={`Choose file for ${label.toLowerCase()}`} aria-describedby={id + '-hint'}
        onClick={() => picker.current?.click()}><Upload size={15} aria-hidden="true" />{linkedDocument ? 'Replace file' : 'Choose file'}</button>
      <span id={id + '-hint'} className="text-xs text-slate-600">Drop a PDF, PNG, or JPG up to 10 MB</span>
      {busy && <span className="text-xs font-medium text-emerald-800" role="status">Uploading…</span>}
    </div>
    {linkedDocument ? <div className="flex min-w-0 items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs text-emerald-900">
      <FileCheck2 size={16} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate font-medium" title={linkedDocument.filename}>{linkedDocument.filename}</span>
      <a className="font-semibold underline" href={linkedDocument.url} target="_blank" rel="noreferrer"
        aria-label={`Preview ${linkedDocument.filename}`}>Preview</a>
      <button type="button" aria-label="Remove uploaded document" disabled={busy} className="inline-flex p-1 hover:bg-emerald-100"
        onClick={() => { changeUrl(''); setUploaded(undefined); setUploadError(''); }}><X size={15} aria-hidden="true" /></button>
    </div> : url && documentUrl.safeParse(url).success && <a className="w-fit text-xs font-medium underline"
      href={url} target="_blank" rel="noreferrer">View linked document</a>}
    <details className="text-xs text-slate-700">
      <summary className="w-fit cursor-pointer font-medium">Use a URL instead</summary>
      <div className="mt-2">
        <Field label={`${label} URL (optional)`}>
          <input type="url" placeholder="https://" value={url} disabled={busy} onChange={(event) => {
            changeUrl(event.target.value); setUploaded(undefined); setUploadError('');
          }} />
        </Field>
      </div>
    </details>
    {message && <p className="text-xs text-rose-700" role="alert">{message}</p>}
  </fieldset>;
}
