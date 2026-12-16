import { useState, type FormEvent } from 'react';
import type {
  CreateStudyPlanInput,
  StudyPlan,
  UpdateStudyPlanInput,
} from '../../shared/types';

interface StudyPlanModalProps {
  initial?: StudyPlan | null;
  onClose: () => void;
  onCreate: (input: CreateStudyPlanInput) => Promise<void>;
  onUpdate: (id: string, patch: UpdateStudyPlanInput) => Promise<void>;
}

export function StudyPlanModal({
  initial,
  onClose,
  onCreate,
  onUpdate,
}: StudyPlanModalProps) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [targetCompany, setTargetCompany] = useState(
    initial?.targetCompany ?? '',
  );
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? '');
  const [why, setWhy] = useState(initial?.why ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        targetCompany: targetCompany.trim(),
        dueDate: dueDate.trim() || null,
        why,
      };
      if (initial) {
        await onUpdate(initial.id, payload);
      } else {
        await onCreate(payload);
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save study plan',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{initial ? 'Edit Study Plan' : 'New Study Plan'}</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        <form className="form-grid" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="plan-title">Plan Title *</label>
            <input
              id="plan-title"
              className="input"
              required
              placeholder="e.g. Google SWE Intern — 3 Week Sprint"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="plan-company">Target Company</label>
              <input
                id="plan-company"
                className="input"
                placeholder="e.g. Google"
                value={targetCompany}
                onChange={(e) => setTargetCompany(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="plan-due">Due Date</label>
              <input
                id="plan-due"
                className="input"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="plan-why">What &amp; Why (goals, focus areas)</label>
            <textarea
              id="plan-why"
              className="textarea"
              rows={5}
              placeholder="What this role focuses on, key patterns to sharpen, and why these problems were chosen..."
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
          </div>

          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Create Plan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
