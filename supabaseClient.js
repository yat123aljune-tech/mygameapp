import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm';

// IMPORTANT: Replace with your Supabase project URL and anon key
const supabaseUrl = 'https://vfrmohhylqwkzvcytvjr.supabase.co';
const supabaseKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZmcm1vaGh5bHF3a3p2Y3l0dmpyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE5ODY1MDcsImV4cCI6MjA4NzU2MjUwN30.AMQd_ndOQaa07rfr5-J8yuTWjonHq3_CJ99OxgBCWRs';

// Create a single Supabase client for interacting with your database
export const supabase = createClient(supabaseUrl, supabaseKey);