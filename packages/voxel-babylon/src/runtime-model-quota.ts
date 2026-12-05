/** A runtime model operation exceeded a configured admission limit. */
export class RuntimeModelQuotaError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeModelQuotaError';
  }
}
