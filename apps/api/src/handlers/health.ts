import type { Request, Response } from "express";

// `contentSha` is the digest of the content snapshot baked into this image.
// It is optional so a local checkout without a synced knowledge base still
// reports healthy; the shape is otherwise unchanged.
export function createHealthHandler({
  contentSha,
}: {
  contentSha?: string | undefined;
}) {
  return function healthHandler(_req: Request, res: Response): void {
    res.json(
      contentSha
        ? { status: "ok", contentSha: contentSha.slice(0, 12) }
        : { status: "ok" },
    );
  };
}
