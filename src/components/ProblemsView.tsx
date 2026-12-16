import { useMemo, useState } from 'react';
import type {
  CreateProblemInput,
  Problem,
  ProblemsMap,
  UpdateProblemInput,
} from '../../shared/types';
import { ProblemModal } from './ProblemModal';

interface ProblemsViewProps {
  problems: ProblemsMap;
  onCreate: (input: CreateProblemInput) => Promise<void>;
  onUpdate: (id: string, patch: UpdateProblemInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

type StatusFilter = 'all' | 'solved' | 'unsolved' | 'revise';

function difficultyClass(diff?: string): string {
  if (diff === 'Easy') return 'badge badge-easy';
  if (diff === 'Medium') return 'badge badge-medium';
  if (diff === 'Hard') return 'badge badge-hard';
  return 'badge';
}

export function ProblemsView({
  problems,
  onCreate,
  onUpdate,
  onDelete,
}: ProblemsViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [companyFilter, setCompanyFilter] = useState('');
  const [editing, setEditing] = useState<Problem | null | 'new'>(null);

  const problemList = useMemo(
    () =>
      Object.values(problems).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ),
    [problems],
  );

  const allCompanies = useMemo(() => {
    const set = new Set<string>();
    for (const p of problemList) {
      for (const c of p.companies) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [problemList]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return problemList.filter((p) => {
      if (statusFilter === 'solved' && !p.solved) return false;
      if (statusFilter === 'unsolved' && p.solved) return false;
      if (statusFilter === 'revise' && !p.revise) return false;
      if (companyFilter && !p.companies.includes(companyFilter)) return false;

      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        String(p.leetcodeNumber ?? '').includes(q) ||
        p.topics.some((t) => t.toLowerCase().includes(q)) ||
        p.companies.some((c) => c.toLowerCase().includes(q)) ||
        p.notes.toLowerCase().includes(q)
      );
    });
  }, [problemList, search, statusFilter, companyFilter]);

  const solvedCount = useMemo(
    () => problemList.filter((p) => p.solved).length,
    [problemList],
  );
  const reviseCount = useMemo(
    () => problemList.filter((p) => p.revise).length,
    [problemList],
  );

  return (
    <section>
      <div className="toolbar">
        <div className="filters">
          <input
            className="input search-input"
            placeholder="Search title, #, topic, company…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          >
            <option value="all">All ({problemList.length})</option>
            <option value="unsolved">
              Unsolved ({problemList.length - solvedCount})
            </option>
            <option value="solved">Solved ({solvedCount})</option>
            <option value="revise">Revise ({reviseCount})</option>
          </select>
          {allCompanies.length > 0 && (
            <select
              className="select"
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
            >
              <option value="">All Companies</option>
              {allCompanies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setEditing('new')}
        >
          + Add Problem
        </button>
      </div>

      <div className="card table-wrap">
        {filtered.length === 0 ? (
          <div className="empty-state">
            {problemList.length === 0
              ? 'No problems tracked yet. Click "+ Add Problem" to add your first one.'
              : 'No problems match the current filter.'}
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 44 }}>Done</th>
                <th>Problem</th>
                <th>Difficulty</th>
                <th>Topics</th>
                <th>Companies</th>
                <th>Revise</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id} className={p.solved ? 'row-solved' : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={p.solved}
                      aria-label={`Mark ${p.title} solved`}
                      onChange={() => void onUpdate(p.id, { solved: !p.solved })}
                    />
                  </td>
                  <td>
                    <a
                      className="problem-link"
                      href={p.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {p.leetcodeNumber !== undefined && (
                        <span className="lc-num">#{p.leetcodeNumber}</span>
                      )}
                      {p.title}
                    </a>
                    {p.notes.trim() && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {p.notes.split('\n')[0].slice(0, 72)}
                      </div>
                    )}
                  </td>
                  <td>
                    {p.difficulty ? (
                      <span className={difficultyClass(p.difficulty)}>
                        {p.difficulty}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <div className="tag-list">
                      {p.topics.length > 0 ? (
                        p.topics.map((t) => (
                          <span key={t} className="badge">
                            {t}
                          </span>
                        ))
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="tag-list">
                      {p.companies.length > 0 ? (
                        p.companies.map((c) => (
                          <span key={c} className="badge">
                            {c}
                          </span>
                        ))
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`icon-toggle ${p.revise ? 'active' : ''}`}
                      onClick={() => void onUpdate(p.id, { revise: !p.revise })}
                    >
                      {p.revise ? 'Revise' : 'Mark'}
                    </button>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditing(p)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger"
                      onClick={() => {
                        if (window.confirm(`Delete "${p.title}"?`)) {
                          void onDelete(p.id);
                        }
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing !== null && (
        <ProblemModal
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onCreate={onCreate}
          onUpdate={onUpdate}
        />
      )}
    </section>
  );
}
