-- =============================================================================
-- Mellow Chords: Upgrade get_shared_playlist RPC for Short Cloud Share Links
-- Date: 2026-12-05
-- Safe & idempotent: preserves existing public.playlists rows and tokens,
-- ensures items_meta column exists, and upgrades public.get_shared_playlist
-- so shared setlists include Chordtabs image keys, source URLs, ChordPro,
-- original keys, and per-item gig cues/breaks.
-- =============================================================================

alter table if exists public.playlists
  add column if not exists items_meta jsonb;

create or replace function public.get_shared_playlist(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_pl record;
  v_songs jsonb;
begin
  if p_token is null or length(trim(p_token)) = 0 then
    return null;
  end if;

  select p.id, p.user_id, p.name, p.items_meta
    into v_pl
    from public.playlists p
   where p.share_token = p_token
     and p.is_shared = true
   limit 1;

  if not found then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'title', coalesce(s.title, ''),
        'artist', coalesce(s.artist, ''),
        'key', coalesce(s.song_key, ''),
        'original_key', coalesce(s.original_key, s.song_key, ''),
        'shift', coalesce(s.shift, 0),
        'text', coalesce(s.content, ''),
        'images', coalesce(to_jsonb(s.images), '[]'::jsonb),
        'src', coalesce(s.src, ''),
        'chordpro_content', coalesce(s.chordpro_content, ''),
        'source_domain', coalesce(s.source_domain, ''),
        'is_verified', coalesce(s.is_verified, false)
      )
      order by pi.position asc
    ),
    '[]'::jsonb
  )
    into v_songs
    from public.playlist_items pi
    join public.songs s
      on s.id = pi.song_id
     and s.user_id = v_pl.user_id
   where pi.playlist_id = v_pl.id;

  return jsonb_build_object(
    'name', coalesce(v_pl.name, 'สคริปต์เพลงที่แชร์มา'),
    'songs', v_songs,
    'rawItems', coalesce(v_pl.items_meta, '[]'::jsonb)
  );
end;
$$;

grant execute on function public.get_shared_playlist(text) to anon, authenticated;
