import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { FixtureChat, FixtureNewChat } from "./FixtureChat";
import { FixtureMaster } from "./FixtureMaster";
import { fixtureState } from "./fixtures";
import { LiveChat } from "./LiveChat";

/** The "chat" tab kind. Design fixtures render only with `?fixture=figma` in dev builds. */
export function ChatSurface(props: SurfaceProps) {
  if (fixtureActive("figma")) {
    if (props.tab.params.fixture === true) {
      if (props.tab.params.master !== undefined) return <FixtureMaster />;
      const state = fixtureState(props.tab.title);
      if (state) return <FixtureChat tab={props.tab} state={state} />;
    }
    if (props.tab.params.chatId === undefined && props.tab.params.master === undefined) return <FixtureNewChat />;
  }
  return <LiveChat {...props} />;
}
