import { useEffect } from "react";
import { rivePlayer } from "../embeds/rive-player";
import { shaderPlayer } from "../shaders/scheduler";
import { useKeyframesStylesheet, useView } from "../store";
import { motionClock, useMotionPlaying } from "./clock";

/**
 * The canvas's side of the motion clock (clock.ts), rendered once per canvas and in the prototype player: hands the
 * zoom menu's Play motion and reduced motion override to the clock, the canvas zoom and the clock's state to the
 * shader player, and puts the file's keyframes and the motion rules in one <style data-straye-keyframes> (the same
 * block the server's render page carries, @straye/doc render.ts).
 */
export function MotionClock() {
  const zoom = useView((view) => view.camera.zoom);
  const play = useView((view) => view.settings.playMotion);
  const override = useView((view) => view.settings.motionDespiteReducedMotion);
  const playing = useMotionPlaying();
  const stylesheet = useKeyframesStylesheet();
  useEffect(() => motionClock.configure({ play, overrideReducedMotion: override }), [play, override]);
  useEffect(() => shaderPlayer.setZoom(zoom), [zoom]);
  useEffect(() => rivePlayer.setZoom(zoom), [zoom]);
  useEffect(() => shaderPlayer.setPaused(!playing), [playing]);
  return <style data-straye-keyframes="">{stylesheet}</style>;
}
