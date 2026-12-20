---
"effect": patch
---

Keep typed failures fetched by `Router.prefetch` during a navigation so mounting pages render the failure immediately without refetching or flashing `Initial`, and drop any unwatched bare failure once the navigation settles or is superseded.
