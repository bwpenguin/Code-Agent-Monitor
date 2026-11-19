/**
 * @file Shared exclusion for live monitoring lists while preserving session history.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

function monitoredSessionClause(column) {
  return (
    column +
    " NOT IN (SELECT session_id FROM hidden_monitor_sessions UNION ALL " +
    "SELECT session_id FROM codex_guardian_sessions)"
  );
}

module.exports = { monitoredSessionClause };
