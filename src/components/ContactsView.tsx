import { useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  FileSpreadsheet,
  Mail,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CONTACT_STATUSES,
  isValidEmailFormat,
  isValidLinkedinUrl,
  LIMITS,
  STATUS_LABELS_SV,
  type ContactRecord,
  type ContactStatus,
} from '../shared/constants';

interface ContactsViewProps {
  contacts: ContactRecord[];
  loading: boolean;
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  onAddContact: (input: {
    name: string;
    email: string;
    linkedinUrl: string;
    company: string;
    role: string;
    notes: string;
  }) => Promise<void>;
  onUpdateContact: (
    id: string,
    input: {
      name: string;
      email: string;
      linkedinUrl: string;
      company: string;
      role: string;
      notes: string;
    }
  ) => Promise<void>;
  onDeleteContact: (id: string) => Promise<void>;
  onBulkImport: (
    rows: Array<{
      name: string;
      email: string;
      linkedinUrl: string;
      company: string;
      role: string;
      notes: string;
    }>
  ) => Promise<number>;
  onOpenComposer: (contacts: ContactRecord[]) => void;
}

const STATUS_TEXT_COLORS: Record<ContactStatus, string> = {
  new: 'text-slate-600',
  drafted: 'text-amber-700',
  sent: 'text-emerald-700',
  replied: 'text-[#0F4C5C]',
  failed: 'text-red-700',
};

interface ImportRow {
  name: string;
  email: string;
  linkedinUrl: string;
  company: string;
  role: string;
  notes: string;
}

const MAX_CSV_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_IMPORT_ROWS = 100;

function detectCsvDelimiter(firstLine: string): ',' | ';' | '\t' {
  const counts = {
    ';': (firstLine.match(/;/g) || []).length,
    ',': (firstLine.match(/,/g) || []).length,
    '\t': (firstLine.match(/\t/g) || []).length,
  };
  if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
  if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t';
  return ',';
}

function parseCsvMatrix(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

function inferNameFromEmail(email: string): string {
  if (!email) return 'Okänd kontakt';
  return (
    email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Okänd kontakt'
  );
}

function parseCsvContent(
  rawText: string,
  existingContacts: ContactRecord[]
): { rows: ImportRow[]; skippedInvalid: number; skippedDuplicates: number } {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return { rows: [], skippedInvalid: 0, skippedDuplicates: 0 };

  const firstLine = cleaned.split(/\r?\n/)[0] || '';
  const delimiter = detectCsvDelimiter(firstLine);
  const matrix = parseCsvMatrix(cleaned, delimiter);
  if (matrix.length === 0) return { rows: [], skippedInvalid: 0, skippedDuplicates: 0 };

  const existingEmails = new Set(
    existingContacts.map((c) => c.email.trim().toLowerCase()).filter(Boolean)
  );
  const existingLinkedin = new Set(
    existingContacts
      .map((c) => c.linkedinUrl.trim().toLowerCase().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  const seenEmails = new Set<string>();
  const seenLinkedin = new Set<string>();

  const headerNorm = matrix[0].map((h) => h.toLowerCase().trim());
  const findCol = (patterns: RegExp[]) =>
    headerNorm.findIndex((h) => patterns.some((p) => p.test(h)));

  const colName = findCol([/^(namn|name|full\s*name|fullständigt\s*namn|kontakt)$/]);
  const colFirst = findCol([/^(förnamn|fornamn|first\s*name|given\s*name)$/]);
  const colLast = findCol([/^(efternamn|last\s*name|surname|family\s*name)$/]);
  const colEmail = findCol([/^(e-?post|epostadress|e-?postadress|e-?mail|email\s*address|mail)$/]);
  const colLinkedin = findCol([/linkedin|^(profil|profile\s*url)$/]);
  const colCompany = findCol([/^(företag|foretag|bolag|company|organization|organisation|company\s*name)$/]);
  const colRole = findCol([/^(roll|role|titel|title|befattning|position|job\s*title)$/]);
  const colNotes = findCol([/^(anteckning|anteckningar|notes?|kommentar|kontext)$/]);

  const hasHeader =
    colName !== -1 ||
    colFirst !== -1 ||
    colLast !== -1 ||
    colEmail !== -1 ||
    colLinkedin !== -1 ||
    colCompany !== -1 ||
    colRole !== -1;

  const dataRows = hasHeader ? matrix.slice(1) : matrix;
  const rows: ImportRow[] = [];
  let skippedInvalid = 0;
  let skippedDuplicates = 0;

  for (const cells of dataRows) {
    let name = '';
    let email = '';
    let linkedinUrl = '';
    let company = '';
    let role = '';
    let notes = '';

    if (hasHeader) {
      const first = colFirst !== -1 ? cells[colFirst] || '' : '';
      const last = colLast !== -1 ? cells[colLast] || '' : '';
      name = (colName !== -1 ? cells[colName] || '' : '') || [first, last].filter(Boolean).join(' ');
      email = colEmail !== -1 ? cells[colEmail] || '' : '';
      linkedinUrl = colLinkedin !== -1 ? cells[colLinkedin] || '' : '';
      company = colCompany !== -1 ? cells[colCompany] || '' : '';
      role = colRole !== -1 ? cells[colRole] || '' : '';
      notes = colNotes !== -1 ? cells[colNotes] || '' : '';
    }

    // Flexible fallback scan per row if header didn't pinpoint email/linkedin
    const leftover: string[] = [];
    if (!email || !linkedinUrl || (!hasHeader && !name)) {
      for (const cell of cells) {
        if (!cell) continue;
        if (!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cell)) {
          email = cell;
        } else if (!linkedinUrl && /linkedin\.com/i.test(cell)) {
          linkedinUrl = cell;
        } else if (!hasHeader) {
          leftover.push(cell);
        }
      }
    }

    if (!hasHeader) {
      name = name || leftover[0] || '';
      company = company || leftover[1] || '';
      role = role || leftover[2] || '';
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanLinkedin = linkedinUrl.trim();
    const normLinkedin = cleanLinkedin.toLowerCase().replace(/\/+$/, '');

    const validEmail = cleanEmail && isValidEmailFormat(cleanEmail) ? cleanEmail : '';
    const validLinkedin = cleanLinkedin && isValidLinkedinUrl(cleanLinkedin) ? cleanLinkedin : '';

    if (!validEmail && !validLinkedin) {
      skippedInvalid += 1;
      continue;
    }

    const isDup =
      (validEmail && (existingEmails.has(validEmail) || seenEmails.has(validEmail))) ||
      (validLinkedin && (existingLinkedin.has(normLinkedin) || seenLinkedin.has(normLinkedin)));

    if (isDup) {
      skippedDuplicates += 1;
      continue;
    }

    if (validEmail) seenEmails.add(validEmail);
    if (validLinkedin) seenLinkedin.add(normLinkedin);

    rows.push({
      name: (name.trim() || inferNameFromEmail(validEmail)).slice(0, LIMITS.NAME_MAX),
      email: validEmail.slice(0, LIMITS.EMAIL_MAX),
      linkedinUrl: validLinkedin.slice(0, LIMITS.LINKEDIN_URL_MAX),
      company: company.trim().slice(0, LIMITS.COMPANY_MAX),
      role: role.trim().slice(0, LIMITS.ROLE_MAX),
      notes: notes.trim().slice(0, LIMITS.NOTES_MAX),
    });
  }

  return { rows, skippedInvalid, skippedDuplicates };
}

function parseBulkLines(raw: string): ImportRow[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: ImportRow[] = [];

  for (const line of lines) {
    // Skip common header row
    if (/^(namn|name)[,;\t]/i.test(line)) continue;
    const parts = line.split(/[,;\t]/).map((p) => p.trim().replace(/^["']|["']$/g, ''));

    // Flexible parsing: detect email and linkedin URL anywhere in the row
    let email = '';
    let linkedinUrl = '';
    const others: string[] = [];

    for (const part of parts) {
      if (!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part)) {
        email = part;
      } else if (!linkedinUrl && /linkedin\.com/i.test(part)) {
        linkedinUrl = part;
      } else if (part) {
        others.push(part);
      }
    }

    if (!email && !linkedinUrl) continue;

    results.push({
      name: (others[0] || inferNameFromEmail(email)).slice(0, LIMITS.NAME_MAX),
      email: email.slice(0, LIMITS.EMAIL_MAX),
      linkedinUrl: linkedinUrl.slice(0, LIMITS.LINKEDIN_URL_MAX),
      company: (others[1] || '').slice(0, LIMITS.COMPANY_MAX),
      role: (others[2] || '').slice(0, LIMITS.ROLE_MAX),
      notes: '',
    });
  }

  return results;
}

export function ContactsView({
  contacts,
  loading,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  onAddContact,
  onUpdateContact,
  onDeleteContact,
  onBulkImport,
  onOpenComposer,
}: ContactsViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ContactStatus>('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [editing, setEditing] = useState<ContactRecord | null>(null);

  // Add/Edit form state
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [company, setCompany] = useState('');
  const [role, setRole] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Bulk import & CSV file state
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [bulkText, setBulkText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvPreview, setCsvPreview] = useState<{
    rows: ImportRow[];
    skippedInvalid: number;
    skippedDuplicates: number;
  }>({ rows: [], skippedInvalid: 0, skippedDuplicates: 0 });
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.company.toLowerCase().includes(q) ||
        c.role.toLowerCase().includes(q) ||
        c.linkedinUrl.toLowerCase().includes(q)
      );
    });
  }, [contacts, search, statusFilter]);

  const parsedPreview = useMemo(() => parseBulkLines(bulkText), [bulkText]);
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((c) => selectedIds.includes(c.id));
  const selectedContacts = useMemo(
    () => contacts.filter((c) => selectedIds.includes(c.id)),
    [contacts, selectedIds]
  );

  function openNewModal() {
    setEditing(null);
    setName('');
    setEmail('');
    setLinkedinUrl('');
    setCompany('');
    setRole('');
    setNotes('');
    setFormError(null);
    setShowAddModal(true);
  }

  function openEditModal(c: ContactRecord) {
    setEditing(c);
    setName(c.name);
    setEmail(c.email);
    setLinkedinUrl(c.linkedinUrl);
    setCompany(c.company);
    setRole(c.role);
    setNotes(c.notes);
    setFormError(null);
    setShowAddModal(true);
  }

  async function handleSaveContact(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const cleanName = name.trim();
    const cleanEmail = email.trim();
    const cleanLinkedin = linkedinUrl.trim();

    if (!cleanName) {
      setFormError('Ange kontaktens namn.');
      return;
    }
    if (!cleanEmail && !cleanLinkedin) {
      setFormError('Ange minst e-postadress eller LinkedIn-URL.');
      return;
    }
    if (cleanEmail && !isValidEmailFormat(cleanEmail)) {
      setFormError('Ogiltig e-postadress.');
      return;
    }
    if (cleanLinkedin && !isValidLinkedinUrl(cleanLinkedin)) {
      setFormError('Ogiltig LinkedIn-URL (t.ex. https://www.linkedin.com/in/namn).');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        email: cleanEmail,
        linkedinUrl: cleanLinkedin,
        company: company.trim(),
        role: role.trim(),
        notes: notes.trim(),
      };
      if (editing) {
        await onUpdateContact(editing.id, payload);
      } else {
        await onAddContact(payload);
      }
      setShowAddModal(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Kunde inte spara kontakten.');
    } finally {
      setSaving(false);
    }
  }

  function openCsvPicker() {
    setCsvError(null);
    if (csvInputRef.current) {
      csvInputRef.current.value = '';
      csvInputRef.current.click();
    }
  }

  async function handleCsvFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setCsvFileName(file.name);
    setCsvError(null);

    if (file.size > MAX_CSV_FILE_BYTES) {
      setCsvPreview({ rows: [], skippedInvalid: 0, skippedDuplicates: 0 });
      setCsvError('Filen är för stor (max 2 MB).');
      setCsvModalOpen(true);
      return;
    }

    try {
      const content = await file.text();
      const parsed = parseCsvContent(content, contacts);
      setCsvPreview(parsed);
      if (parsed.rows.length === 0) {
        setCsvError(
          parsed.skippedDuplicates > 0
            ? 'Alla kontakter i CSV-filen finns redan i listan.'
            : 'Inga giltiga kontakter hittades. Kontrollera att filen har minst e-postadress eller LinkedIn-URL.'
        );
      }
      setCsvModalOpen(true);
    } catch {
      setCsvPreview({ rows: [], skippedInvalid: 0, skippedDuplicates: 0 });
      setCsvError('Kunde inte läsa CSV-filen. Kontrollera att den är sparad som UTF-8.');
      setCsvModalOpen(true);
    }
  }

  async function handleCsvImportConfirm() {
    if (csvPreview.rows.length === 0) return;
    setCsvImporting(true);
    setCsvError(null);
    try {
      await onBulkImport(csvPreview.rows.slice(0, MAX_IMPORT_ROWS));
      setCsvModalOpen(false);
      setCsvFileName('');
      setCsvPreview({ rows: [], skippedInvalid: 0, skippedDuplicates: 0 });
    } catch (err) {
      setCsvError(err instanceof Error ? err.message : 'Kunde inte importera CSV-filen.');
    } finally {
      setCsvImporting(false);
    }
  }

  async function handleBulkImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    setImportError(null);
    if (parsedPreview.length === 0) {
      setImportError('Inga giltiga rader hittades. Varje rad behöver en e-postadress eller LinkedIn-URL.');
      return;
    }
    setImporting(true);
    try {
      await onBulkImport(parsedPreview.slice(0, 50));
      setBulkText('');
      setShowImportModal(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Kunde inte importera kontakter.');
    } finally {
      setImporting(false);
    }
  }

  function formatDate(d?: Date | null) {
    if (!d) return '—';
    return new Intl.DateTimeFormat('sv-SE', {
      day: '2-digit',
      month: 'short',
    }).format(d);
  }

  return (
    <div className="space-y-6">
      {/* Hidden CSV file picker */}
      <input
        ref={csvInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={(e) => void handleCsvFileSelected(e)}
        className="hidden"
        aria-label="Välj CSV-fil med kontakter"
      />

      {/* Compact metrics strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-xs text-slate-500">Totalt kontakter</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {contacts.length}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Med e-postadress</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {contacts.filter((c) => Boolean(c.email)).length}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Med LinkedIn-URL</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {contacts.filter((c) => Boolean(c.linkedinUrl)).length}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Kontaktade</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {contacts.filter((c) => c.status === 'sent' || c.status === 'replied').length}
          </p>
        </div>
      </div>

      {/* Toolbar: Search, segmented filter, actions */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Sök namn, företag, e-post..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(['all', ...CONTACT_STATUSES] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'all' ? 'Alla' : STATUS_LABELS_SV[st]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openCsvPicker}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Importera CSV</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setShowImportModal(true);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importera lista</span>
          </button>
          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Lägg till kontakt</span>
          </button>
        </div>
      </div>

      {/* Contextual selection bar */}
      {selectedContacts.length > 0 && (
        <div className="flex items-center justify-between gap-4 px-4 py-3 bg-[#0F4C5C]/5 border border-[#0F4C5C]/20 rounded-lg">
          <p className="text-sm text-slate-900">
            <span className="font-semibold tabular-nums">{selectedContacts.length}</span>{' '}
            {selectedContacts.length === 1 ? 'kontakt vald' : 'kontakter valda'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectAll([])}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
            >
              Rensa val
            </button>
            <button
              type="button"
              onClick={() => onOpenComposer(selectedContacts)}
              className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Generera &amp; skicka</span>
            </button>
          </div>
        </div>
      )}

      {/* Contacts Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-4">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="h-9 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <h3 className="text-base font-medium text-slate-900">
              {contacts.length === 0 ? 'Inga kontakter ännu' : 'Inga kontakter matchar filtret'}
            </h3>
            <p className="mt-2 text-sm text-slate-500 max-w-sm mx-auto">
              {contacts.length === 0
                ? 'Lägg till en person manuellt eller klistra in en lista med e-postadresser och LinkedIn-länkar för att börja.'
                : 'Prova att ändra din sökning eller välja ett annat statusfilter.'}
            </p>
            {contacts.length === 0 && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={openNewModal}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Lägg till första kontakten</span>
                </button>
                <button
                  type="button"
                  onClick={openCsvPicker}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Importera CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowImportModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Importera lista</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={() =>
                        onSelectAll(allFilteredSelected ? [] : filtered.map((c) => c.id))
                      }
                      aria-label="Välj alla synliga kontakter"
                      className="rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                    />
                  </th>
                  <th className="py-3 px-3">Namn &amp; roll</th>
                  <th className="py-3 px-3">E-postadress</th>
                  <th className="py-3 px-3">LinkedIn</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Senast</th>
                  <th className="py-3 pl-3 pr-4 text-right w-40">Åtgärder</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((c) => {
                  const checked = selectedIds.includes(c.id);
                  return (
                    <tr
                      key={c.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        checked ? 'bg-[#0F4C5C]/[0.03]' : ''
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleSelect(c.id)}
                          aria-label={`Välj ${c.name}`}
                          className="rounded border-slate-300 text-[#0F4C5C] focus:ring-[#0F4C5C]"
                        />
                      </td>
                      <td className="py-3 px-3 align-middle">
                        <p className="font-medium text-slate-900 truncate max-w-[220px]">
                          {c.name}
                        </p>
                        <p className="text-xs text-slate-500 truncate max-w-[220px]">
                          {[c.role, c.company].filter(Boolean).join(' · ') || '—'}
                        </p>
                      </td>
                      <td className="py-3 px-3 align-middle">
                        {c.email ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-700 truncate max-w-[230px]">
                            <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{c.email}</span>
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">Saknas</span>
                        )}
                      </td>
                      <td className="py-3 px-3 align-middle">
                        {c.linkedinUrl ? (
                          <a
                            href={c.linkedinUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-[#0F4C5C] hover:underline whitespace-nowrap"
                          >
                            <span>Öppna profil</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-xs text-slate-400">Saknas</span>
                        )}
                      </td>
                      <td className="py-3 px-3 align-middle">
                        <span className={`text-xs font-medium whitespace-nowrap ${STATUS_TEXT_COLORS[c.status]}`}>
                          {STATUS_LABELS_SV[c.status]}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-middle text-right text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatDate(c.lastContactedAt || c.createdAt)}
                      </td>
                      <td className="py-3 pl-3 pr-4 align-middle text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenComposer([c])}
                            className="px-2.5 py-1.5 text-xs font-medium text-[#0F4C5C] hover:bg-[#0F4C5C]/10 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Skicka
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(c)}
                            aria-label={`Redigera ${c.name}`}
                            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteContact(c.id)}
                            aria-label={`Ta bort ${c.name}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Contact Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                {editing ? 'Redigera kontakt' : 'Lägg till kontakt'}
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="Stäng"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveContact} className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Fullständigt namn *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={LIMITS.NAME_MAX}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Anna Lindberg"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    E-postadress
                  </label>
                  <input
                    type="email"
                    maxLength={LIMITS.EMAIL_MAX}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="anna@foretag.se"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    LinkedIn-URL
                  </label>
                  <input
                    type="text"
                    maxLength={LIMITS.LINKEDIN_URL_MAX}
                    value={linkedinUrl}
                    onChange={(e) => setLinkedinUrl(e.target.value)}
                    placeholder="https://www.linkedin.com/in/anna"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Företag
                  </label>
                  <input
                    type="text"
                    maxLength={LIMITS.COMPANY_MAX}
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    placeholder="Nordic Tech AB"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Roll / titel
                  </label>
                  <input
                    type="text"
                    maxLength={LIMITS.ROLE_MAX}
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    placeholder="VD / Marknadschef"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Anteckning / kontext (används vid AI-generering)
                  </label>
                  <textarea
                    rows={3}
                    maxLength={LIMITS.NOTES_MAX}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="T.ex. träffades på seminarium eller lanserade ny tjänst nyligen..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
                  />
                </div>
              </div>

              {formError && (
                <p className="text-xs text-red-700" role="alert">
                  {formError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {saving ? 'Sparar...' : editing ? 'Spara ändringar' : 'Lägg till kontakt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Importera kontaktlista</h2>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                aria-label="Stäng"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleBulkImportSubmit} className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Klistra in en kontakt per rad (komma-, semikolon- eller tabbseparerad). E-postadress och LinkedIn-URL identifieras automatiskt. Max 50 kontakter per import.
              </p>
              <textarea
                rows={7}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={'Anna Lindberg, anna@bolag.se, https://linkedin.com/in/anna, Bolag AB, VD\nErik Ek, erik@exempel.se, https://linkedin.com/in/erik, Exempel AB, CTO'}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F4C5C]/20 focus:border-[#0F4C5C]"
              />
              <p className="text-xs text-slate-500 tabular-nums">
                Identifierade giltiga rader: <strong className="text-slate-900">{parsedPreview.length}</strong>
              </p>

              {importError && (
                <p className="text-xs text-red-700" role="alert">
                  {importError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="submit"
                  disabled={importing || parsedPreview.length === 0}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {importing
                    ? 'Importerar...'
                    : `Importera ${Math.min(parsedPreview.length, 50)} kontakter`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Preview Modal */}
      {csvModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900">Importera CSV-fil</h2>
                {csvFileName && (
                  <p className="text-xs font-mono text-slate-500 truncate mt-0.5">{csvFileName}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setCsvModalOpen(false)}
                aria-label="Stäng"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <p className="tabular-nums">
                  Klart att importera:{' '}
                  <strong className="text-slate-900">
                    {Math.min(csvPreview.rows.length, MAX_IMPORT_ROWS)}
                  </strong>{' '}
                  {csvPreview.rows.length === 1 ? 'kontakt' : 'kontakter'}
                  {csvPreview.rows.length > MAX_IMPORT_ROWS && (
                    <span className="text-amber-700">
                      {' '}
                      (de första {MAX_IMPORT_ROWS} av {csvPreview.rows.length} importeras)
                    </span>
                  )}
                </p>
                <div className="flex items-center gap-3 text-slate-500 tabular-nums">
                  {csvPreview.skippedDuplicates > 0 && (
                    <span>Dubbletter hoppas över: {csvPreview.skippedDuplicates}</span>
                  )}
                  {csvPreview.skippedInvalid > 0 && (
                    <span>Ogiltiga rader: {csvPreview.skippedInvalid}</span>
                  )}
                </div>
              </div>

              {csvPreview.rows.length > 0 && (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto max-h-64">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
                        <tr>
                          <th className="py-2 px-3 font-medium">Namn</th>
                          <th className="py-2 px-3 font-medium">E-post</th>
                          <th className="py-2 px-3 font-medium">LinkedIn</th>
                          <th className="py-2 px-3 font-medium">Företag / roll</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {csvPreview.rows.slice(0, 8).map((row, idx) => (
                          <tr key={`${row.email}-${row.linkedinUrl}-${idx}`}>
                            <td className="py-2 px-3 text-slate-900 font-medium truncate max-w-[140px]">
                              {row.name}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600 truncate max-w-[170px]">
                              {row.email || '—'}
                            </td>
                            <td className="py-2 px-3 text-slate-600 truncate max-w-[130px]">
                              {row.linkedinUrl ? 'Finns' : '—'}
                            </td>
                            <td className="py-2 px-3 text-slate-600 truncate max-w-[150px]">
                              {[row.role, row.company].filter(Boolean).join(' · ') || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {csvPreview.rows.length > 8 && (
                    <p className="px-3 py-2 text-[11px] text-slate-500 bg-slate-50/70 border-t border-slate-100">
                      Visar 8 av {csvPreview.rows.length} kontakter i förhandsgranskningen.
                    </p>
                  )}
                </div>
              )}

              {csvError && (
                <p className="text-xs text-red-700" role="alert">
                  {csvError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={csvImporting}
                  onClick={openCsvPicker}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Välj annan fil
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={csvImporting}
                    onClick={() => setCsvModalOpen(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Avbryt
                  </button>
                  <button
                    type="button"
                    disabled={csvImporting || csvPreview.rows.length === 0}
                    onClick={() => void handleCsvImportConfirm()}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] rounded-lg hover:bg-[#0B3B48] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {csvImporting
                      ? 'Importerar...'
                      : `Importera ${Math.min(csvPreview.rows.length, MAX_IMPORT_ROWS)} kontakter`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
