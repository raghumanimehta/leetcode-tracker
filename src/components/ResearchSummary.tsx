import { MarkdownView } from '../utils/markdown';

interface ResearchSummaryProps {
  researchSummary?: string;
  searchQueries?: string[];
  emptyText?: string;
}

export function ResearchSummary({
  researchSummary,
  searchQueries,
  emptyText,
}: ResearchSummaryProps) {
  const queries = searchQueries ?? [];
  const hasSummary = Boolean(researchSummary?.trim());
  const hasQueries = queries.length > 0;

  if (!hasSummary && !hasQueries && !emptyText) {
    return null;
  }

  return (
    <div className="research-summary-body">
      {(hasSummary || emptyText) && (
        <div>
          <div className="section-label">How the agent reached this conclusion</div>
          {hasSummary ? (
            <MarkdownView text={researchSummary!} />
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {emptyText}
            </p>
          )}
        </div>
      )}

      {hasQueries && (
        <div>
          <div className="section-label">
            What was searched ({queries.length})
          </div>
          <ul className="search-query-list">
            {queries.map((query) => (
              <li key={query} className="search-query-item">
                {query}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
