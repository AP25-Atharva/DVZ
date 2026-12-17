import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Navbar } from './shared/navbar';
import { ConfirmDialog, Toasts } from './shared/overlays';
import { environment } from '../environments/environment';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, Navbar, ConfirmDialog, Toasts],
  template: `
    <app-navbar />
    @if (demo) {
      <div class="bg-warning-subtle text-warning-emphasis small text-center py-1 px-3">
        <i class="bi bi-info-circle me-1"></i>Read-only demo: data is a snapshot of the BatchWise database, and changes are not saved.
      </div>
    }
    <main class="container-xl px-3 px-lg-4 py-4">
      <router-outlet />
    </main>
    <app-confirm-dialog />
    <app-toasts />
  `,
})
export class App {
  readonly demo = environment.demo;
}
