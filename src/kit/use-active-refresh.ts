import * as React from "react";

export function useActiveRefresh(active: boolean | undefined, refresh: () => void | Promise<void>): void {
  const previous = React.useRef<boolean | undefined>(undefined);
  const callback = React.useRef(refresh);
  callback.current = refresh;
  React.useEffect(() => {
    const current = active === true;
    if (current && previous.current === false) void callback.current();
    previous.current = current;
  }, [active]);
}
