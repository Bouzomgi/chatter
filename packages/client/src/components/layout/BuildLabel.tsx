// The commit this build came from, as a faint line in the header's corner.
// Only staging builds set VITE_COMMIT_SHA (see deploy-stack.yml), so in prod
// this renders nothing and the SHA isn't in the bundle.
export default function BuildLabel() {
  const sha = import.meta.env.VITE_COMMIT_SHA
  if (!sha) return null
  return (
    <span
      data-testid="build-label"
      title={`Deployed commit ${sha}`}
      style={{
        position: 'absolute',
        right: '25px',
        top: '4px',
        fontSize: '10px',
        lineHeight: 1,
        color: 'rgba(255, 255, 255, 0.85)',
        padding: '2px 6px',
        borderRadius: '4px',
        border: '1px solid rgba(255, 255, 255, 0.35)',
        backgroundColor: 'rgba(0, 0, 0, 0.12)',
        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.2)',
        pointerEvents: 'none',
      }}
    >
      {sha.slice(0, 7)}
    </span>
  )
}
