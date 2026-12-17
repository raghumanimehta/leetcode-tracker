import { useState, type FormEvent } from 'react';
import type {
  CreateProblemInput,
  Difficulty,
  Problem,
  UpdateProblemInput,
} from '../../shared/types';
import { MarkdownView } from '../utils/markdown';

interface ProblemModalProps {
  initial?: Problem | null;
  onClose: () => void;
  onCreate: (input: CreateProblemInput) => Promise<void>;
  onUpdate: (id: string, patch: UpdateProblemInput) => Promise<void>;
}

function parseCsv(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ProblemModal({
  initial,
  onClose,
  onCreate,
  onUpdate,
}: ProblemModalProps) {
  const [leetcodeNumber, setLeetcodeNumber] = useState(
    initial?.leetcodeNumber ? String(initial.leetcodeNumber) : '',
  );
  const [title, setTitle] = useState(initial?.title ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [difficulty, setDifficulty] = useState<Difficulty | ''>(
    initial?.difficulty ?? '',
  );
  const [topics, setTopics] = useState(initial?.topics.join(', ') ?? '');
  const [companies, setCompanies] = useState(
    initial?.companies.join(', ') ?? '',
  );
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [solved, setSolved] = useState(initial?.solved ?? false);
  const [revise, setRevise] = useState(initial?.revise ?? false);
  const [previewNotes, setPreviewNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    try {
      const parsedNum = leetcodeNumber.trim()
        ? Number(leetcodeNumber.trim())
        : undefined;
      if (
        parsedNum !== undefined &&
        (!Number.isInteger(parsedNum) || parsedNum <= 0)
      ) {
        throw new Error('LeetCode # must be a positive whole number');
      }

      if (initial) {
        await onUpdate(initial.id, {
          leetcodeNumber: parsedNum ?? null,
          title: title.trim(),
          url: url.trim(),
          difficulty: difficulty || null,
          topics: parseCsv(topics),
          companies: parseCsv(companies),
          notes,
          solved,
          revise,
        });
      } else {
        await onCreate({
          leetcodeNumber: parsedNum,
          title: title.trim(),
          url: url.trim(),
          difficulty: difficulty || undefined,
          topics: parseCsv(topics),
          companies: parseCsv(companies),
          notes,
          solved,
          revise,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save problem');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{initial ? 'Edit Problem' : 'Add Problem'}</h2>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={saving}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {error && <div className="banner error-banner">{error}</div>}

        <form className="form-grid" onSubmit={handleSubmit}>
          <div className="form-row">
            <div className="field">
              <label htmlFor="lc-num">LeetCode #</label>
              <input
                id="lc-num"
                className="input"
                type="number"
                min={1}
                placeholder="e.g. 146"
                value={leetcodeNumber}
                onChange={(e) => setLeetcodeNumber(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="difficulty">Difficulty</label>
              <select
                id="difficulty"
                className="select"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as Difficulty | '')}
              >
                <option value="">Unspecified</option>
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="title">Title *</label>
            <input
              id="title"
              className="input"
              required
              placeholder="e.g. LRU Cache"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="url">LeetCode Link *</label>
            <input
              id="url"
              className="input"
              type="url"
              required
              placeholder="https://leetcode.com/problems/lru-cache/"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="topics">Topics (comma-separated)</label>
              <input
                id="topics"
                className="input"
                placeholder="Hash Table, Linked List"
                value={topics}
                onChange={(e) => setTopics(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="companies">Companies (comma-separated)</label>
              <input
                id="companies"
                className="input"
                placeholder="Google, Amazon, Meta"
                value={companies}
                onChange={(e) => setCompanies(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '20px', padding: '4px 0' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={solved}
                onChange={(e) => setSolved(e.target.checked)}
              />
              Solved
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={revise}
                onChange={(e) => setRevise(e.target.checked)}
              />
              Save for future revision
            </label>
          </div>

          <div className="field">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <label htmlFor="notes">Notes (Markdown supported)</label>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setPreviewNotes((p) => !p)}
              >
                {previewNotes ? 'Edit' : 'Preview'}
              </button>
            </div>
            {previewNotes ? (
              <div className="card" style={{ padding: '10px 12px', minHeight: 110 }}>
                <MarkdownView text={notes} />
              </div>
            ) : (
              <textarea
                id="notes"
                className="textarea"
                rows={5}
                placeholder="- Key insight, time/space complexity, edge cases..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            )}
          </div>

          <div className="form-actions">
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Add Problem'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
