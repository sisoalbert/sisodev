import { useState } from 'react';

import { LegalDocumentBody } from '@/components/legal-document';
import { SegmentedControl } from '@/components/segmented-control';
import { SubPage } from '@/components/settings-ui';
import { LEGAL_DOCS, type LegalDocKey } from '@/content/legal';

const DOC_KEYS: readonly LegalDocKey[] = ['terms', 'privacy', 'cookies', 'licensing'];

const DOC_OPTIONS = DOC_KEYS.map((value) => ({ value, label: LEGAL_DOCS[value].shortTitle }));

/** In-app view of the same documents served publicly at /terms, /privacypolicy and /cookiepolicy. */
export default function TermsScreen() {
  const [doc, setDoc] = useState<LegalDocKey>('terms');

  return (
    <SubPage title="Terms & Policies" subtitle="Terms, privacy, cookies and licensing.">
      <SegmentedControl label="Document" options={DOC_OPTIONS} value={doc} onChange={setDoc} />
      <LegalDocumentBody doc={LEGAL_DOCS[doc]} />
    </SubPage>
  );
}
