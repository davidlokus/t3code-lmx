import type { SVGProps } from "react";

// Matches the 1.75px stroke weight index.css applies to Lucide icons.
export function AutoSwarmIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M14.54 5.51A8 8 0 0 1 19.88 11.71" />
      <path d="M17.3 19.09A8 8 0 0 1 9.26 20.62" />
      <path d="M4.16 14.69A8 8 0 0 1 6.86 6.97" />
      <circle cx="12" cy="5.1" r="2.5" />
      <circle cx="18.93" cy="17.1" r="2.5" />
      <circle cx="5.07" cy="17.1" r="2.5" />
      <circle cx="12" cy="13.1" r="1.65" fill="currentColor" stroke="none" />
    </svg>
  );
}
