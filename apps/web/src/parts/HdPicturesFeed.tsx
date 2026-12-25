// Keeps the map's and the lists' HD pictures (hdPictures.ts) to what this
// person has switched on and the server has now. Mounted once, in main.tsx.

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { usePreferences } from '../theme/PrefsProvider';
import { hdPicturesFor, setHdPictures } from './hdPictures';

/** The packs this server has. A change by an admin comes with a live hint ('parts-library'). */
export function useHdPacks(enabled = true) {
  return useQuery({ queryKey: ['hd-packs'], queryFn: api.parts.hdPacks, staleTime: 5 * 60 * 1000, enabled });
}

export function HdPicturesFeed() {
  const on = usePreferences().prefs.hdPacks;
  // Nobody who has none on asks for the list here.
  const list = useHdPacks(!!on?.length);
  const packs = list.data?.packs;
  const listPending = list.isLoading;
  useEffect(() => setHdPictures(hdPicturesFor(packs, on), { listPending }), [packs, on, listPending]);
  return null;
}
