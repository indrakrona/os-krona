import { useRef, useState, type DragEvent } from 'react';
import { HardDrive, Download, FileText, Image as ImageIcon, Paperclip, Trash2, Upload } from 'lucide-react';
import { useStore, useMe } from '../store';
import { del } from '../lib/api';
import { cx } from '../lib/util';
import type { Level, Task } from '../types';

const MAX = 100 * 1024 * 1024;

export const MAX_FILE = MAX;
export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/** Upload one file with progress (fetch cannot report upload progress). A draft belongs to a comment being written. */
export function uploadFile(taskId: string, file: File, onProgress: (p: number) => void, draft = false) {
  return new Promise<{ id: string; name: string; size: number; mime: string }>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/tasks/${encodeURIComponent(taskId)}/attachments`);
    x.withCredentials = true;
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) return resolve(JSON.parse(x.responseText || '{}'));
      let msg = `Upload failed (${x.status})`;
      try {
        msg = JSON.parse(x.responseText).message ?? msg;
      } catch {
        if (x.status === 413) msg = 'That file is too big. The limit is 100 MB.';
      }
      reject(new Error(msg));
    };
    x.onerror = () => reject(new Error('K-OS cannot reach the server. Check your connection.'));
    const fd = new FormData();
    if (draft) fd.append('draft', '1');
    fd.append('file', file, file.name);
    x.send(fd);
  });
}

export function Attachments({ t, level }: { t: Task; level: Level | null }) {
  const s = useStore();
  const me = useMe();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<{ name: string; p: number }[]>([]);
  const [over, setOver] = useState(false);
  const canAdd = level === 'comment' || level === 'edit' || level === 'full';
  const canEditAll = level === 'edit' || level === 'full';
  const files = t.attachments ?? [];

  const add = async (list: FileList | File[]) => {
    for (const f of Array.from(list)) {
      if (f.size > MAX) {
        s.toast(`${f.name} is over 100 MB, so it was not uploaded`);
        continue;
      }
      setUploading((u) => [...u, { name: f.name, p: 0 }]);
      try {
        await uploadFile(t.id, f, (p) => setUploading((u) => u.map((x) => (x.name === f.name ? { ...x, p } : x))));
      } catch (e) {
        s.toast(`${f.name}: ${(e as Error).message}`);
      }
      setUploading((u) => u.filter((x) => x.name !== f.name));
    }
    await s.resync();
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (canAdd && e.dataTransfer.files.length) void add(e.dataTransfer.files);
  };

  if (!files.length && !canAdd) return null;
  return (
    <div onDragOver={(e) => { if (canAdd) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <div className="sec-h">
        <h3>Files</h3>
        {files.length > 0 && <span className="muted">{files.length}</span>}
        <span className="grow" />
        {canAdd && <button className="btn btn--quiet" onClick={() => input.current?.click()}><Paperclip className="ic" /> Add files</button>}
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) void add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length === 0 && uploading.length === 0 ? (
        <button type="button" className={cx('drop', over && 'is-over')} onClick={() => input.current?.click()}>
          <Upload className="ic" /> Drop files here or choose them. Up to 100 MB each.
        </button>
      ) : (
        <div className={cx('files', over && 'is-over')}>
          {files.map((f) => {
            const who = s.members.find((m) => m.id === f.uploadedBy);
            const image = f.mime.startsWith('image/');
            return (
              <div className="file" key={f.id}>
                <a className="file__main" href={`/api/attachments/${f.id}?inline=1`} target="_blank" rel="noreferrer" title={`Open ${f.name}`}>
                  {image ? <ImageIcon className="ic" /> : <FileText className="ic" />}
                  <span className="file__name">{f.name}</span>
                </a>
                <span className="file__meta">{fileSize(f.size)} · {who?.name.split(' ')[0] ?? 'Someone'}</span>
                {f.inDrive && <span className="file__drive" title="Saved in Google Drive"><HardDrive className="ic" /></span>}
                <a className="icon-btn" href={`/api/attachments/${f.id}`} download={f.name} aria-label={`Download ${f.name}`}><Download className="ic" /></a>
                {(canEditAll || f.uploadedBy === me.id) && (
                  <button className="icon-btn" aria-label={`Remove ${f.name}`} onClick={async () => {
                    try {
                      await del(`/api/attachments/${f.id}`);
                      await s.resync();
                      s.toast(`Removed ${f.name}`);
                    } catch (e) {
                      s.toast((e as Error).message);
                    }
                  }}><Trash2 className="ic" /></button>
                )}
              </div>
            );
          })}
          {uploading.map((u) => (
            <div className="file file--up" key={u.name}>
              <span className="file__main"><Upload className="ic" /><span className="file__name">{u.name}</span></span>
              <span className="file__bar"><i style={{ width: `${Math.round(u.p * 100)}%` }} /></span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
