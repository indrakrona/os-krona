/** True in the build that talks to the K-OS API (npm run build:server). The demo build keeps data in the browser. */
export const SERVER = import.meta.env.VITE_SERVER === '1';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** While previewing K-OS as someone else, nothing may be changed. */
let readOnly = false;
export const setReadOnly = (v: boolean) => {
  readOnly = v;
};

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  if (readOnly && method !== 'GET') throw new ApiError(0, 'You are previewing as someone else. Exit the preview to make changes.');
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'K-OS cannot reach the server. Check your connection.');
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
    throw new ApiError(res.status, msg || `The server answered ${res.status}`);
  }
  return data as T;
}

export const get = <T>(p: string) => api<T>('GET', p);
export const post = <T>(p: string, b: unknown = {}) => api<T>('POST', p, b);
export const patch = <T>(p: string, b: unknown) => api<T>('PATCH', p, b);
export const put = <T>(p: string, b: unknown) => api<T>('PUT', p, b);
export const del = <T>(p: string) => api<T>('DELETE', p);
