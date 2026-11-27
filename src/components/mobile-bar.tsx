import { Avatar, MenuItem, MenuSeparator } from "@straye/ui";
import { useNavigate } from "@tanstack/react-router";
import { portraitFor } from "~/lib/people";
import { AccountMenu } from "./account-menu";
import { Mark } from "./icons";
import { useMe } from "./signed-in";
import { WorkspaceMenuItems } from "./workspace-switcher";

/**
 * Below 768 px the sidebar collapses into this top bar (07 Mobile): the mark and name on the left, the avatar on
 * the right. The avatar opens the account menu, which also carries the navigation.
 */
export function MobileBar() {
  const me = useMe();
  const navigate = useNavigate();
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between bg-page px-5 pt-2 pb-4 md:hidden">
      <span className="flex items-center gap-2 text-text">
        <Mark size={22} />
        <span className="text-lg leading-[22px] font-semibold tracking-page">{me.team.name}</span>
      </span>
      <AccountMenu
        compact
        trigger={<Avatar name={me.name} src={portraitFor(me.email)} size={30} />}
        extra={
          <>
            <WorkspaceMenuItems onNavigate={(to) => void navigate({ to })} />
            <MenuSeparator />
            <MenuItem onClick={() => navigate({ to: "/" })}>Recents</MenuItem>
            <MenuItem onClick={() => navigate({ to: "/search", search: { q: "" } })}>Search</MenuItem>
            <MenuItem onClick={() => navigate({ to: "/files" })}>Files</MenuItem>
            <MenuItem onClick={() => navigate({ to: "/projects", search: { q: "" } })}>Projects</MenuItem>
            <MenuItem onClick={() => navigate({ to: "/archive" })}>Archive</MenuItem>
            <MenuItem onClick={() => navigate({ to: "/team/members" })}>Team settings</MenuItem>
            <MenuSeparator />
          </>
        }
      />
    </header>
  );
}
