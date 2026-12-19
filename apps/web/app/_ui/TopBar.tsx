export function TopBar({ title, online }: { title: string; online: boolean }) {
  return (
    <header className="topbar">
      <h1 className="topbar-title">{title}</h1>
      <span className={`topbar-state state-${online ? 'online' : 'offline'}`}>
        <span className="topbar-dot" aria-hidden="true" />
        <span role="status">{online ? 'Laptop online' : 'Laptop offline'}</span>
      </span>
      <form method="post" action="/api/auth/logout">
        <button type="submit" className="btn text topbar-out">
          Sign out
        </button>
      </form>
    </header>
  )
}
