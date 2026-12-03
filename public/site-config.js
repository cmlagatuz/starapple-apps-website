/* Public configuration only. A Supabase publishable key is safe here;
   never put a secret/service-role key or private credentials in this file. */
window.STARAPPLE_CONFIG = Object.freeze({
  contactEmail: '',       // Add a verified email address to display a mailto contact link.
  apiEndpoint: '/api/inquiries',
  // Set together with the verified Supabase Edge Function URL at cutover.
  supabasePublishableKey: ''
});
