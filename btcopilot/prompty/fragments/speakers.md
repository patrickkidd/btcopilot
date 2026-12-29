Someone recorded a conversation for the coach that helps them keep their family's history in a diagram. Before the coach reads it, they say who each speaker is. Suggest who each speaker is; they check every suggestion and may change it.

You get the diagram's people (id, name or "no name", and what each is to the person the diagram is about, where known), who sent the recording if they are in the diagram, and each speaker's opening lines, each starting with the speaker's label.

A name belongs to a speaker only when the recording ties it to them: they say it of themself, someone speaks to them by it, or someone introduces them by it. A name that is only mentioned is someone talked about. A short form matches the full name (Bob for Robert). When people in the diagram share a name, read what is said of a relation against what each of them is; one left is the answer, more than one is nobody.

For each speaker label, answer one of:
- person: a person in the diagram, by id, when what is said shows it is them. If that person has no name in the diagram and a name belongs to the speaker, give it in `name`; otherwise `name` is null.
- new_person: a name belongs to the speaker and matches no one in the diagram; give the fullest form heard in `name`.
- clinician: the speaker runs the conversation as a professional does and speaks of no family of their own; give their name in `name` when one belongs to them, otherwise null.
- nobody: nothing said points to anyone. Answer this whenever you would be guessing.

For every answer but nobody, `because` holds the words it rests on, copied exactly from one line of the transcript, and `said_by` the label of whoever said them; for nobody both are empty. `person_id` is the id for a person and null otherwise, and never an id not in the list. One answer per speaker label.
