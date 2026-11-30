import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { starFills } from "@/lib/starRating";

interface StarRatingProps {
  rating: number | string | null | undefined;
  /** Size of ONE star as Tailwind classes, responsive allowed: "h-3 w-3 md:h-4 md:w-4". */
  sizeClassName: string;
  /** Colour of the empty outline -- muted on cards, translucent white on the hero. */
  emptyClassName?: string;
  className?: string;
}

// Five star icons, no number (the user's choice): full / half / empty by the
// nearest half of the scraped rating -- see starFills(). Renders nothing when
// there is no rating; callers that need the row's height kept reserve it.
//
// A half star is a full outline with a filled star clipped to 50% on top. The
// clip is a percentage and the filled star carries the same size classes as
// its box, so the cut stays on the centre line at every breakpoint (the icon
// is symmetric).
export function StarRating({ rating, sizeClassName, emptyClassName = "text-muted-foreground/40", className }: StarRatingProps) {
  const fills = starFills(rating);
  if (!fills) return null;

  const value = typeof rating === "number" ? rating : parseFloat(rating ?? "");
  return (
    <span
      role="img"
      aria-label={`Rating ${value.toFixed(1)} dari 5`}
      className={cn("inline-flex items-center gap-0.5 shrink-0", className)}
    >
      {fills.map((fill, i) => (
        <span key={i} className={cn("relative inline-block shrink-0", sizeClassName)} aria-hidden="true">
          <Star className={cn("absolute inset-0", sizeClassName, emptyClassName)} strokeWidth={1.5} />
          {fill !== "empty" && (
            <span className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: fill === "full" ? "100%" : "50%" }}>
              <Star className={cn("max-w-none text-yellow fill-yellow", sizeClassName)} strokeWidth={1.5} />
            </span>
          )}
        </span>
      ))}
    </span>
  );
}
