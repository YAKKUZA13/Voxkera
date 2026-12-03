export interface LabScene {
  dispose(): void;
  diagnostics?(): { sourceHash: string | null; socketPosition?: number[]; attachmentAnchor?: number[]; lastEditMs: number };
  modelFingerprint?(): Promise<{ geometry: string; color: string }>;
}
