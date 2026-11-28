# Design system (implemented in src/web/styles.css)
Primary #0F4C5C, background #F7FAFB, white cards, 16px body, 4px spacing scale, 44px touch targets, 8-12px radii, visible yellow focus ring.
Navigation: sidebar >=1024px, icon rail 768-1023px, drawer + bottom bar <768px. Tables become stacked cards <768px. Dialogs become bottom sheets on phones.
<<<<<<< HEAD
Every data screen has loading, empty, error/forbidden, conflict and success states. The optional browser walkthrough generates screenshots under `test-results/`.
=======
Every data screen has loading, empty, error/forbidden, conflict and success states. Screenshots: `screenshots/`.
>>>>>>> origin/main

The public event page uses the platform's teal on a warm paper background and a prominent session-code entry point. Workspace navigation uses badges with visible labels or accessible names. The test player uses indigo and a sticky top band; its mobile question navigator expands inline. Symbols and accessible names distinguish all five visit, answer and review states; the outline marks the current question.

Paginated views place Previous and Next above results. Major collections use API cursors; reports that need the full response for export paginate the rendered rows. Question-bank checkboxes combine alternatives within a filter and intersect different filters.

Dashboard paper rows link to the paper detail as a single keyboard target. Keep the substantive content in the preview, and show compact metadata and a status badge on the dashboard. Import warnings and skipped rows are visible in both the paginated report and its downloadable workbook.
