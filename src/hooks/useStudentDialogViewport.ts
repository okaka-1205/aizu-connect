import { useLayoutEffect, useRef } from "react";

export function useStudentDialogViewport() {
  const backdrop = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const element = backdrop.current;
    if (!element || !viewport) return;

    const update = () => {
      element.style.setProperty(
        "--student-visible-height",
        `${viewport.height}px`,
      );
      element.style.setProperty(
        "--student-visible-top",
        `${viewport.offsetTop}px`,
      );
      element.toggleAttribute("data-compact-viewport", viewport.height < 520);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);

  return backdrop;
}
