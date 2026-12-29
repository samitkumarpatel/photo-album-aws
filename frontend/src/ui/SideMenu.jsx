import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { FolderOpen, Heart, Images, Menu as MenuIcon, Share2, Trash2, UsersRound, X } from 'lucide-react'
import { useAccount } from './AuthGate.jsx'

const WIDE = '(min-width: 900px)'
const STORAGE_KEY = 'side-menu'

export const LIBRARY_LINKS = [
  { to: '/photos', label: 'Photos', icon: Images },
  { to: '/albums', label: 'Albums', icon: FolderOpen, nested: true },
  { to: '/sharing', label: 'Sharing', icon: Share2 },
]

export const isCurrent = (link, pathname) => pathname === link.to || (!!link.nested && pathname.startsWith(link.to + '/'))

/** True where the menu sits beside the page; narrower screens open it over the page instead. */
export function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const query = window.matchMedia(WIDE)
    const change = () => setWide(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  return wide
}

function readCollapsed() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) return stored === 'collapsed'
  } catch {}
  return window.innerWidth < 1100
}

/** Menu state: a remembered collapsed/expanded choice on wide screens, and an open/closed drawer elsewhere. */
export function useSideMenu() {
  const wide = useWide()
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (wide) setOpen(false) }, [wide])
  const close = useCallback(() => setOpen(false), [])
  function toggle() {
    if (!wide) { setOpen(true); return }
    setCollapsed(!collapsed)
    try { localStorage.setItem(STORAGE_KEY, collapsed ? 'expanded' : 'collapsed') } catch {}
  }
  return { wide, collapsed, open, close, toggle, expanded: wide ? !collapsed : open }
}

export function MenuButton({ menu }) {
  const label = menu.wide ? (menu.collapsed ? 'Expand menu' : 'Collapse menu') : 'Open menu'
  return <button className="icon-button menu-toggle" aria-label={label} title={label} aria-expanded={menu.expanded} onClick={menu.toggle}><MenuIcon size={22} /></button>
}

export function SideMenu({ menu }) {
  if (menu.wide) return <nav className="side-menu" aria-label="Main navigation"><Links iconsOnly={menu.collapsed} /></nav>
  return menu.open ? <Drawer close={menu.close} /> : null
}

function Links({ iconsOnly = false, onNavigate }) {
  const { pathname } = useLocation()
  const account = useAccount()
  const [photos, albums, sharing] = LIBRARY_LINKS
  const item = link => {
    const { to, label, icon: Icon } = link, current = isCurrent(link, pathname)
    return <Link key={to} to={to} className={'side-link' + (current ? ' active' : '')} aria-current={current ? 'page' : undefined} title={iconsOnly ? label : undefined} onClick={onNavigate}>
      <Icon size={21} aria-hidden="true" /><span className="side-label">{label}</span>
    </Link>
  }
  return <>
    {[photos, sharing].map(item)}
    <span className="side-heading" aria-hidden="true">Library</span>
    {[{ to: '/favorites', label: 'Favorites', icon: Heart }, albums, { to: '/trash', label: 'Recently Deleted', icon: Trash2 }].map(item)}
    {account?.admin && <><span className="side-heading" aria-hidden="true">Admin</span>{item({ to: '/people', label: 'People', icon: UsersRound })}</>}
  </>
}

// A modal dialog keeps focus inside the drawer, closes on Escape, and returns focus to the menu button.
function Drawer({ close }) {
  const ref = useRef(null)
  useEffect(() => {
    const node = ref.current
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={ref} className="side-drawer" aria-label="Menu" onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === e.currentTarget) close() }}>
    <nav className="side-menu" aria-label="Main navigation">
      <div className="side-drawer-head"><strong>Stillroom</strong><button className="icon-button" aria-label="Close menu" onClick={close}><X size={20} /></button></div>
      <Links onNavigate={close} />
    </nav>
  </dialog>
}
