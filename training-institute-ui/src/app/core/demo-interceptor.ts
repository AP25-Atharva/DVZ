import { HttpErrorResponse, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import { DEMO_DATA } from './demo-data';

/**
 * Static demo mode (used by the Vercel build, where no backend is deployed).
 * Answers every GET to the API from a bundled snapshot of the database and
 * applies the same list filters as the server. Writes are refused.
 */
const ID_KEY: Record<string, string> = {
  courses: 'courseId', trainers: 'trainerId', students: 'studentId', batches: 'batchId', enrolments: 'enrolmentId',
};

function filterList(items: any[], params: Map<string, string>): any[] {
  return items.filter(item => {
    for (const [key, value] of params) {
      if (value === '') continue;
      if (key === 'search') {
        if (!JSON.stringify(item).toLowerCase().includes(value.toLowerCase())) return false;
      } else if (key in item && String(item[key]) !== value) {
        return false;
      }
    }
    return true;
  });
}

export const demoInterceptor: HttpInterceptorFn = (req, next) => {
  if (!environment.demo || !req.url.startsWith(environment.apiUrl)) return next(req);

  if (req.method !== 'GET') {
    return throwError(() => new HttpErrorResponse({
      status: 403, url: req.url,
      error: { message: 'This is a read-only demo of BatchWise. Changes are not saved.', fieldErrors: {} },
    }));
  }

  const parts = req.url.slice(environment.apiUrl.length).split('?')[0].split('/').filter(Boolean);
  const [entity, id, sub] = parts;
  const ok = (body: unknown) => of(new HttpResponse({ status: 200, body: structuredClone(body) })).pipe(delay(80));
  const notFound = () => throwError(() => new HttpErrorResponse({
    status: 404, url: req.url, error: { message: 'Record not found.', fieldErrors: {} },
  }));

  if (entity === 'dashboard') return ok(DEMO_DATA['dashboard']);
  if (entity === 'batches' && id && sub === 'summary') {
    const s = DEMO_DATA['summaries'][id];
    return s ? ok(s) : notFound();
  }
  const list: any[] | undefined = DEMO_DATA[entity];
  if (!list) return notFound();
  if (id) {
    const row = list.find(x => String(x[ID_KEY[entity]]) === id);
    return row ? ok(row) : notFound();
  }
  const params = new Map(req.params.keys().map(k => [k, req.params.get(k) ?? '']));
  return ok(filterList(list, params));
};
