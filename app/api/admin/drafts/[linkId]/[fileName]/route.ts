import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { verifyAdminSession } from '@/lib/admin-auth';
import { getLinkById } from '@/db';
import { getDraftDirForLink, isSafeFileName, resolveInside } from '@/lib/security';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ linkId: string; fileName: string }> }
) {
  const isAdmin = await verifyAdminSession();
  if (!isAdmin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { linkId, fileName } = await params;
  let decodedFileName: string;
  try {
    decodedFileName = decodeURIComponent(fileName);
  } catch {
    return NextResponse.json({ error: 'Invalid file name' }, { status: 400 });
  }

  // SECURITY (F179620): linkId must be a UUID of an existing link, fileName a
  // single path component, and the resolved path must stay inside drafts/<linkId>.
  if (!isSafeFileName(decodedFileName)) {
    return NextResponse.json({ error: 'Invalid file name' }, { status: 400 });
  }
  const draftDir = getDraftDirForLink(linkId);
  if (!draftDir || !getLinkById(linkId)) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 });
  }
  const filePath = resolveInside(draftDir, decodedFileName);
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 });
  }

  const buffer = fs.readFileSync(filePath);
  const ext = path.extname(decodedFileName).toLowerCase();
  const mimeType = ext === '.docx'
    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    : ext === '.pdf' ? 'application/pdf' : 'application/octet-stream';

  const inline = new URL(request.url).searchParams.get('inline') === '1';
  const disposition = inline
    ? `inline; filename="${encodeURIComponent(decodedFileName)}"`
    : `attachment; filename="${encodeURIComponent(decodedFileName)}"`;
  return new NextResponse(buffer, {
    headers: {
      'Content-Type': mimeType,
      'Content-Disposition': disposition,
      'Content-Length': String(buffer.length),
    },
  });
}
