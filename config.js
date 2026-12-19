// Adressen og den offentlige nøkkelen til Supabase-prosjektet.
// Disse er trygge å ha i koden: det er sikkerhetsreglene (RLS) i databasen
// som bestemmer hvem som får se hva.
// ALDRI legg secret key / service_role key her!
export const SUPABASE_URL = 'https://jlyiphltgjnwbvflxixv.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_2VD2TO8i4zrL1Jgl_ZuY1Q_wKl4ua6g';

// Offentlig nøkkel for push-varsler (den private ligger som secret i Supabase)
export const VAPID_PUBLIC_KEY = 'BH9OAznuGo8AssZQOVDYP5G3MHPaqqLTkUVlxfjKjUmyQDw1UHwpTgItADvfembJiRW_NYTwqAY9p2VTRyi-bMA';
