import { type DemoUser } from '../catalog';

export function DemoUserSwitcher({ users, selectedUserId, onChange }: {
  users: DemoUser[];
  selectedUserId: number | null;
  onChange: (id: number) => void;
}) {
  return <label className="demo-user-switcher" htmlFor="demo-user">
    <span>Demo user <small>No sign-in</small></span>
    <select id="demo-user" value={selectedUserId ?? ''} disabled={!users.length} onChange={(event) => onChange(Number(event.target.value))}>
      {!users.length && <option value="">Loading users…</option>}
      {users.map((user) => <option key={user.id} value={user.id}>{user.displayName}</option>)}
    </select>
  </label>;
}
