# GrabPic privacy, terms and biometric consent

Draft for counsel and the owner. Do not publish or present this draft as
approved. Resolve the controller's legal name, contact and jurisdiction,
organizer responsibilities, vendors, data locations and contracts before use.

## Privacy notice draft

GrabPic helps event attendees find event photographs by comparing a selfie
with facial templates derived from that event's photos. Organizers provide
contact details and event photos. The attendee provides an invite or event
code and may choose to use a camera and submit a selfie. The service uses
event-scoped facial templates, match results and operational metadata to
provide, troubleshoot and protect the service. A match can be inaccurate.

Cloudflare handles the web app, API, queue and photo storage, Render runs
processor code, and Convex stores application records and event-scoped facial
templates. The selfie and images are used for the requested event match.
Templates are not shared across events or sent to analytics. Confirm what
optional analytics and error reporting receive, and the applicable contractual
and international transfer safeguards before publication. Define how people
can request access, deletion, correction, withdrawal and other applicable
rights, how identity is verified, and how disputes and complaints are handled.

## Terms draft

Organizers may upload only photos they have the right to supply and for
which the required notices, permissions and releases have been obtained
before upload. Keep management credentials private and share invitations only
with the intended people. Attendees may access photos they are authorized to
view and may not use GrabPic for surveillance or identifying other people.
GrabPic may suspend misuse and remove expired or unauthorized content.
Selfie matching may miss photos or produce an incorrect result. A participant
can decline biometric processing. Counsel and the owner must define a
nonbiometric access route, support, applicable jurisdiction and liability terms.

## Retention and destruction draft

The intended event limit is at most 30 days from creation, or sooner when the
purpose ends, an authorized deletion is requested, or applicable law requires.
An organizer can request earlier deletion. The hourly cleanup job processes
expired events. Late uploads using a previously issued URL require an additional
bounded R2 scan. Measure deletion lag and verify that originals, thumbnails,
face templates, match and event rows, and processor payloads are removed.
The processor compacts terminal rows and retains replay guards. Confirm the
retention and destruction policy for guards, logs, vendor backups and restores
with counsel. Copies downloaded by recipients are outside the service's
deletion operation. Do not promise an erasure deadline before testing it.

## Biometric consent draft

“I agree that [controller] may create a facial template from my selfie and
compare it with facial templates from photos of [event] solely to find my
event photos. I understand what data is used, the purpose, the retention
schedule, the recipients identified in the privacy notice and how I can
withdraw my consent or request deletion. I can decline and use the
nonbiometric option described in the notice.”

The current attendee checkbox precedes camera access. Organizer imports are
processed before attendee capture, so the checkbox does not authorize face
processing for everyone in uploaded photos. Counsel must approve notice and
release timing, a written/electronic receipt mechanism with version and time,
withdrawal and enforcement, age/minor handling, and the no-match alternative.
Confirm lawful bases and special-category conditions for each use, whether a
DPIA and regional restrictions are required, and rules on sale, disclosure and
protection under applicable law. Review [Illinois BIPA §15](https://www.ilga.gov/documents/legislation/ilcs/documents/074000140K15.htm)
and [GDPR Articles 5, 6, 7, 9, 13–14, 17, 28 and 35](https://eur-lex.europa.eu/eli/reg/2016/679/oj).
