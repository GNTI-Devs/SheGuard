# Architecture Context

## Stack

| Layer      | Technology                                                       | Role                                                        |
| ---------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Framework  | Expo SDK 54 / Expo Router / React Native 0.81                    | Mobile app shell and file-based routing                     |
| Real-time  | `@livekit/react-native`, `@livekit/components-react`, `livekit-client` | WebRTC session, audio, transcriptions, participant attributes |
| AI agent   | Python `livekit-agents` + `livekit-plugins-google` (Gemini Live) | Voice agent worker `sheguard-ai`, deployed to LiveKit Cloud |
| Auth/token | Appwrite Function `generate-livekit-token` (`livekit-server-sdk`) | Signs participant JWTs and dispatches the agent             |
| Storage    | `IStorageService` → AsyncStorage or Appwrite (`react-native-appwrite`) | Profile, check-ins, appointments, transcripts               |
| Maps       | MapLibre GL (WebView), OSM Overpass + Nominatim, `expo-location` | Maternity facility locator                                  |

## System Boundaries

- `app/` — Expo Router screens.
  - `app/_layout.tsx` — Provider tree (Theme → Storage → Connection → AudioPlayer) and route guard (no profile → onboarding).
  - `app/(onboarding)/` — Language, intro, permissions, profile setup, demo auth.
  - `app/(tabs)/` — Home, Tips, History, Hospitals, Profile.
  - `app/conversation.tsx` — Voice session modal (visualizer, captions, emergency overlay).
  - `app/assistant-legacy/`, `app/(start)/` — Legacy template screens.
- `components/` — Shared UI (`CustomAlert`, `HospitalMap`, `HospitalCard`, `AudioGuideIndicator`).
- `utils/` — Facility locator logic: `facilityTags.ts` (OSM tags → card data: address, phone, type, listed services) and `overpass.ts` (Overpass query, bounded retry, error categories). Unit-tested in `utils/__tests__/`.
- `hooks/` — `useConnection` (single source of truth for the LiveKit session), theme, language, audio guide, profile, history hooks.
- `services/storage/` — Storage interface + providers.
- `agent/` — Python worker (`agent.py`), `Dockerfile`, `livekit.toml`, `requirements.txt`.
- `scratch/appwrite-function/` — Source of the deployed Appwrite token function.
- `scripts/run-agent.js` — Cross-platform `npm run agent` launcher.

## Session Flow

1. `useConnection.connect()` builds a unique room name `sheguard-room-<identity>-<n>` and calls the Appwrite function with `{ room, identity, language }`.
2. The function returns a JWT (grant: `roomJoin`, `canUpdateOwnMetadata`; metadata `{language}`) and calls `AgentDispatchClient.createDispatch(room, 'sheguard-ai')`.
3. The app joins the room and sets its `language` attribute. The agent joins, reads the language (attribute, else token metadata), and greets first.
4. **Agent → app events** are participant attributes on the agent:
   | Attribute | Payload | App reaction |
   | --- | --- | --- |
   | `emergency_level` = `red`, `emergency_reason`, `emergency_id` | unique id per event | `setEmergencyMode(true)` → emergency overlay |
   | `log_symptoms` + `log_symptoms_id` | JSON `string[]` + unique id | `saveDailyCheckIn` |
   | `new_appointment` | JSON `{ id, title, datetime }` | `saveAppointment` |
   Every payload carries a unique `id` because LiveKit only emits `ParticipantAttributesChanged` when a value changes.
5. **App → agent**: changing the user's `language` attribute mid-call makes the agent call `agent.update_instructions(...)` and acknowledge in the new language.

## Storage Model

- Persistent: via `IStorageService` (AsyncStorage default; Appwrite optional).
- Volatile: connection state, emergency mode, and agent-speaking flags live in `ConnectionContext`.

## Invariants

1. **Private rooms**: Never connect to or dispatch into a shared fixed room name; every session gets its own room.
2. **Single connection owner**: Only `useConnection` starts/ends LiveKit sessions; screens call `connect()` / `disconnect()`.
3. **Hook wrapping**: LiveKit room hooks must render inside `SessionProvider` / `RoomContext.Provider`.
4. **Agent connect order**: The worker must `ctx.connect()` before starting the `AgentSession` (prevents silent audio).
