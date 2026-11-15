# TeleCheck Pro

TeleCheck Pro is the Next.js web UI for the TeleCheck API. It validates Telegram and MEGA links, shows metadata-rich results, browses saved database links, and tracks contributor activity through a stable browser/device identity, optionally linked to a signed-in account.

![TeleCheck Pro Dashboard](public/preview.png)

## Stack

- Next.js 16 App Router
- React 19
- TypeScript
- Tailwind CSS v4
- Firebase Authentication (email/password and Google sign-in)
- TanStack Query for data fetching and caching
- Motion
- Lucide React
- Sonner
- TanStack React Virtual
- Vercel Analytics

## Getting Started

Prerequisites:

- Node.js 20.9 or newer
- npm

Install dependencies and start the dev server:

```bash
npm install
npm run dev
```

The app runs at `http://localhost:3000`.

On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm`:

```powershell
npm.cmd install
npm.cmd run dev
```

## Environment Variables

Copy `.env.example` to `.env.local` and fill in the values:

```env
# TeleCheck API origin. Falls back to https://telecheck.vercel.app when empty.
NEXT_PUBLIC_TELECHECK_API_URL=

# Firebase web app config (Firebase Console > Project Settings > Your apps)
NEXT_PUBLIC_FIREBASE_API_KEY=
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=
NEXT_PUBLIC_FIREBASE_PROJECT_ID=
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=
NEXT_PUBLIC_FIREBASE_APP_ID=

# Optional: Firebase Auth Emulator for local development
# NEXT_PUBLIC_FIREBASE_EMULATOR_HOST=localhost:9099
```

`API_KEY`, `AUTH_DOMAIN`, `PROJECT_ID` and `APP_ID` are required for sign-in. Without them the app logs a warning and authentication stays disabled. The Saved Links and Contributors pages require a signed-in user.

Firebase web config values are public by design; protect the project with Firebase Auth settings (authorized domains) rather than by hiding them.

## Scripts

```bash
npm run dev     # start the dev server
npm run build   # production build (webpack)
npm run start   # serve the production build
```

## Features

- Single-link validation through `GET /?link=...`.
- Bulk validation through `POST /`. Batches over 25 links run as async jobs (`POST /?async=true`) and are polled through `GET /jobs/:id`.
- Retry for links that came back with an unknown status.
- URL extraction, normalization, and deduplication before bulk checks.
- Email/password and Google sign-in, with a profile page.
- Saved links dashboard with pagination, search, sorting, platform filtering, and contributor filtering.
- Saved-link detail cards with Telegram/MEGA metadata, member counts, status, database id, saved date, and contributor details.
- Copy helpers for individual results, filtered result groups, all saved links, and the saved-link copy modal.
- Saved-link revalidation through `/links/validate`; invalid or expired database links are removed by the backend.
- Global tags: create and delete with `/tags`, assign to saved links with `/links/tags`.
- Contributors leaderboard based on currently active valid links.
- Stable contributor identity stored in browser `localStorage`, with a recovery key shown on the profile page.
- Theme toggle, keyboard navigation shortcuts, installable PWA assets, and mobile zoom support.

## API Integration

The frontend API layer is in `services/api.ts`. It calls:

- `GET /stats?period=24h` for rolling statistics.
- `GET /?link=...` for one link.
- `POST /` (or `POST /?async=true`) for bulk checks, and `GET /jobs/:id` to poll async jobs.
- `GET /links?platform=...&limit=...&offset=...&search=...&tag=...&username=...` for saved links.
- `POST /links/validate?limit=...&offset=...&platform=...` to re-check saved links and clean invalid ones.
- `GET /links/stats` for saved-link totals.
- `GET /tags`, `POST /tags`, `DELETE /tags?...` to list, create, and delete tags.
- `POST /links/tags` to update tags for a saved link.
- `GET /contributors` for the leaderboard.
- `GET /contributors/me` for the current contributor profile.

Contributor identity is sent through query parameters or JSON body fields using `contributor_id`, `device_id`, `recovery_key`, and `contributor_username`. The browser stores identity data under `telecheck_contributor_identity`. When signed in, link checks also send the Firebase ID token in the `Authorization` header.

## Project Structure

```text
app/                     Next.js App Router pages and metadata
app/page.tsx             Main single/bulk validation UI
app/saved/               Saved links route (sign-in required)
app/contributors/        Contributors route (sign-in required)
app/profile/             Profile route
components/              Shared UI and route components
components/AuthModal.tsx Sign-in / sign-up modal
components/ProtectedRoute.tsx
components/SavedLinksPage.tsx
components/ContributorsPage.tsx
components/ResultCard.tsx
components/LinkCopyModal.tsx
contexts/AuthContext.tsx Firebase auth state provider
lib/firebase.ts          Firebase app/auth initialization
services/api.ts          TeleCheck API client helpers and cache
utils/                   Clipboard, tracking, DB, identity, and link helpers
public/                  Icons, manifest, service worker, and preview assets
types.ts                 Shared frontend TypeScript types
```

## Notes

- API data is cached by TanStack Query (shared client in `lib/queryClient.ts`, 2 minute stale time, in memory only). Query definitions and cache keys live in `services/api.ts`. Saved-link requests are cancelled when filters change, and previous results stay visible while the next page loads.
- Mutations mark the affected cache scopes stale with `markStale` (no refetch) or `refreshData` (refetches what is on screen).
- The stats widget polls every 30 seconds, pauses while the tab is hidden or offline, and keeps the last known numbers if a request fails.
- The saved-link validation UI calls the backend in page-sized chunks from the client. For very large databases, a backend job endpoint with progress would be faster and more resilient.
- The service worker is intentionally small and only supports app shell/static asset caching.
- `package.json` overrides `@grpc/grpc-js` to a patched version because `firebase` 13.3.0 still pins a vulnerable 1.9.x release (checked after upgrading from 12.x). Remove the override once Firebase ships a fixed dependency.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
