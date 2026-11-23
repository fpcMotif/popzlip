import type { Schedule } from "./permission.ts";

export interface MonitorGateOptions {
  isTrusted: () => boolean;
  startMonitor: () => boolean;
  schedule: Schedule;
  onActive: () => void;
  retryMs?: number;
}

export class MonitorGate {
  active = false;
  private retryPending = false;
  private options: MonitorGateOptions;

  constructor(options: MonitorGateOptions) {
    this.options = options;
  }

  ensure(): boolean {
    if (this.active) return true;
    if (this.options.isTrusted() && this.options.startMonitor()) {
      this.active = true;
      this.options.onActive();
      return true;
    }
    if (!this.retryPending) {
      this.retryPending = true;
      this.options.schedule(this.options.retryMs ?? 1000, () => {
        this.retryPending = false;
        this.ensure();
      });
    }
    return false;
  }
}
