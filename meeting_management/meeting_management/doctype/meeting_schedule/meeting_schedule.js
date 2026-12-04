// Copyright (c) 2023, FinByz Tech Pvt. Ltd. and contributors
// For license information, please see license.txt
// ElevateMeet (3 Nov 2026): the old top-level `this.frm.add_fetch` / `cur_frm.set_query` broke the whole form on
// Frappe v16 (this.frm is undefined there), so the contact fetch and filter now run in setup.
// ElevateMeet (3 Nov 2026, option A): an internal meeting's people come from the same department or chosen departments
var elevatemeet_departments = (frm) =>
	frm.doc.meeting_type !== "Internal Meeting" ? [] :
	frm.doc.department_scope === "Same Department" ? (frm.doc.department ? [frm.doc.department] : []) :
	(frm.doc.departments || []).map((r) => r.department).filter(Boolean);

var elevatemeet_department_events = {
	department_scope(frm) {
		if (frm.doc.department_scope === "Same Department" && !frm.doc.department) {
			frappe.xcall("meeting_management.elevatemeet.organiser_department", { user: frm.doc.meeting_arranged_by })
				.then((d) => d && frm.set_value("department", d));
		}
	},
	meeting_type(frm) {
		elevatemeet_party_labels(frm);
		// switching between Internal and External Meeting starts the attendee list again (user, 3 Nov 2026)
		if ((frm.doc.attendees || []).length) {
			frm.clear_table("attendees");
			frm.refresh_field("attendees");
		}
		frm.trigger("refresh");
	},
};

// ElevateMeet (3 Nov 2026, user): "Lead" reads "Company Leads"; the name box is Company Name or Applicant Name
function elevatemeet_party_labels(frm) {
	const $sel = frm.fields_dict.party_type && frm.fields_dict.party_type.$input;
	if ($sel) $sel.find('option[value="Lead"]').text(__("Company Leads"));
	frm.set_df_property("organisation", "label", frm.doc.party_type === "Job Applicant" ? __("Applicant Name") : __("Company Name"));
	// Contacts is only for an External Meeting; an Internal Meeting has its agenda in the Meeting section (user, 3 Nov 2026)
	const agenda = frm.fields_dict.meeting_agenda && $(frm.fields_dict.meeting_agenda.wrapper);
	if (agenda && agenda.length) {
		const home = frm.doc.meeting_type === "Internal Meeting" ? frm.fields_dict.is_online : frm.fields_dict.email_id;
		if (home && !agenda.prev().is(home.wrapper)) agenda.insertAfter($(home.wrapper));
	}
}

function elevatemeet_add_members(frm, table, to_row) {
	frm.remove_custom_button(__("Add Department Members"));
	if (frm.doc.meeting_type !== "Internal Meeting" || frm.doc.docstatus > 0) return;
	frm.add_custom_button(__("Add Department Members"), () => {
		const depts = elevatemeet_departments(frm);
		if (!depts.length) {
			frappe.msgprint(__("Pick the department first."));
			return;
		}
		frappe.xcall("meeting_management.elevatemeet.department_people", { departments: depts }).then((people) => {
			const have = new Set((frm.doc[table] || []).map((r) => r.user || r.employee));
			let added = 0;
			(people || []).forEach((p) => {
				if (p.user === frm.doc.meeting_arranged_by || have.has(p.user) || have.has(p.employee)) return;
				Object.assign(frm.add_child(table), to_row(p));
				added++;
			});
			frm.refresh_field(table);
			frappe.show_alert({ message: __("{0} people added", [added]), indicator: "green" });
		});
	});
}

frappe.ui.form.on('Meeting Schedule', Object.assign({}, elevatemeet_department_events, {
	setup: function(frm) {
		frm.add_fetch('contact', 'email_id', 'email_id');
		frm.set_query("contact", function() {
			return {
				query: "frappe.contacts.doctype.contact.contact.contact_query",
				filters: { link_doctype: frm.doc.party_type, link_name: frm.doc.party }
			};
		});
	},

	refresh: function(frm) {
		// ElevateMeet (3 Nov 2026, user): like Meeting, a new schedule opens with only an empty Meeting Type; choosing it shows the rest
		if (frm.is_new()) {
			const waiting = !frm.doc.meeting_type;
			const breaks = ['Section Break', 'Column Break', 'Tab Break'];
			frm.meta.fields.forEach((df) => {
				if (breaks.includes(df.fieldtype) || df.fieldname === 'meeting_type') return;
				frm.toggle_display(df.fieldname, waiting ? false : !df.hidden);
			});
			if (waiting) {
				frm.set_intro(__('Choose the meeting type to start.'));
				return;
			}
			frm.set_intro('');
		}
		frm.set_query("user", "attendees", () => ({ query: "meeting_management.elevatemeet.staff_query", filters: { departments: elevatemeet_departments(frm), organiser: frm.doc.meeting_arranged_by } }));
		frm.set_query("cc_people", () => ({ filters: { enabled: 1, user_type: "System User" } }));
		elevatemeet_add_members(frm, "attendees", (p) => ({ user: p.user, full_name: p.employee_name }));
		frm.set_query('party', () => ({ query: 'meeting_management.elevatemeet.party_query' }));
		elevatemeet_party_labels(frm);
		// a smaller Meeting Agenda box
		frm.fields_dict.meeting_agenda && frm.fields_dict.meeting_agenda.$input && frm.fields_dict.meeting_agenda.$input.css({ height: '72px', 'min-height': '72px' });
		if (frm.doc.status && !frm.is_new()) {
			// 4 Nov 2026: Done and Passed Due (Passed Due is set by itself when a Scheduled meeting's end time passes)
			const st = frm.doc.status;
			frm.set_intro(st === "Cancelled" ? __("This meeting was cancelled.") :
				st === "Held" || st === "Done" ? __("This meeting is done.") :
				st === "Passed Due" ? __("This meeting's time has passed. Set the status to Done, Held or Cancelled.") :
				__("Elevate attendees get a calendar invite when you save, and a Raven reminder an hour before."),
				st === "Cancelled" ? "red" : st === "Held" || st === "Done" ? "green" : st === "Passed Due" ? "orange" : "blue");
		}
		frm.remove_custom_button(__("Cancel Meeting"));
		if (!frm.is_new() && frm.doc.status === "Scheduled") {
			frm.add_custom_button(__("Cancel Meeting"), () => {
				frappe.confirm(__("Cancel this meeting? Elevate attendees get a cancellation."), () => {
					frm.set_value("status", "Cancelled");
					frm.save();
				});
			});
		}
		// ElevateMeet (3 Nov 2026, user): Send Mail sends the meeting and its Notes, in the reminder's layout. To and CC are
		// pill boxes that suggest employees by name (Frappe's own email picker); one window at a time.
		frm.remove_custom_button(__("Send Mail"));
		if (!frm.is_new() && frm.doc.status !== "Cancelled") {
			frm.add_custom_button(__("Send Mail"), () => {
				if (frm._elevatemeet_mail_open) return;
				frm._elevatemeet_mail_open = true;
				const open = () => frappe.xcall("meeting_management.elevatemeet.mail_recipients", { name: frm.doc.name }).then((r) => {
					const d = new frappe.ui.Dialog({
						title: __("Send Mail"),
						fields: [
							{ fieldname: "to", fieldtype: "MultiSelect Pills", label: __("To"), reqd: 1, ignore_validation: true },
							{ fieldname: "cc", fieldtype: "MultiSelect Pills", label: __("CC"), ignore_validation: true,
								description: __("One email to everyone. Type a name to find an employee.") },
						],
						primary_action_label: __("Send"),
						primary_action(v) {
							const list = (x) => (Array.isArray(x) ? x : String(x || "").split(",")).map((e) => e.trim()).filter(Boolean);
							frappe.xcall("meeting_management.elevatemeet.send_meeting_mail", { name: frm.doc.name, to: list(v.to), cc: list(v.cc) }).then((sent) => {
								d.hide();
								frappe.show_alert({ message: __("Sent to {0}", [[...(sent.to || []), ...(sent.cc || [])].join(", ")]), indicator: "green" });
								frm.reload_doc();
							});
						},
					});
					["to", "cc"].forEach((name) => {
						const control = d.fields_dict[name];
						control.get_data = () => {
							const txt = (control.$input?.val() || "").trim();
							frappe.call({ method: "frappe.email.get_contact_list", args: { txt } }).then((res) => {
								const added = new Set(["to", "cc"].flatMap((n) => (d.fields_dict[n].rows || []).map((x) => x.toLowerCase())));
								control.set_data((res.message || []).filter((x) => !added.has((x.value || "").toLowerCase())));
							});
						};
					});
					d.onhide = () => { frm._elevatemeet_mail_open = false; };
					d.show();
					d.set_value("to", (r && r.to) || []);
					d.set_value("cc", (r && r.cc) || []);
				}, () => { frm._elevatemeet_mail_open = false; });
				if (frm.is_dirty()) frm.save().then(open, () => { frm._elevatemeet_mail_open = false; }); else open();
			});
		}
		// ElevateMeet (3 Nov 2026, option A): one form; the notes are on the Notes tab and Mark as Held closes the meeting
		frm.remove_custom_button(__("Mark as Held"));
		if (!frm.is_new() && frm.doc.status === "Scheduled") {
			frm.add_custom_button(__("Mark as Held"), () => {
				const go = () => frappe.xcall("meeting_management.elevatemeet.mark_held", { name: frm.doc.name })
					.then(() => { frappe.show_alert({ message: __("Meeting held"), indicator: "green" }); frm.reload_doc(); });
				if (frm.is_dirty()) frm.save().then(go); else go();
			}).addClass("btn-primary");
		}
	
	},

	email_template:function(frm){
		frm.call({
			method:"frappe.email.doctype.email_template.email_template.get_email_template",
			args:{
				template_name:frm.doc.email_template,
				doc:frm.doc
			},
			callback: function(r){
				
				frm.set_value("invitation_message", r.message.message)

			}
		})
	},

	
	scheduled_from(frm) {
		if (frm.doc.scheduled_from && !frm.doc.scheduled_to){
		    // frm.set_value('scheduled_to',frm.doc.scheduled_from)
			// ElevateMeet: the default length comes from ElevateMeet Settings
			frappe.xcall('meeting_management.elevatemeet.default_duration').then((mins) => {
				frm.set_value('scheduled_to', moment(frappe.datetime.str_to_obj(frm.doc.scheduled_from)).add(mins || 60, 'minutes').format('YYYY-MM-DD HH:mm:ss'));
			});
		}
	},
	validate: function(frm){
		frm.trigger("set_link_documents");
		// frm.trigger("contact_person_name")
	},

	contact_person_name: function(frm) {
		if(frm.doc.contact || frm.doc.contact_person_name){
			let datetime = frappe.datetime.global_date_format(frm.doc.scheduled_from).split(", ");
			let date = datetime[0] || '';
			let time = datetime[1]+"." || '';
			let sign = frappe.boot.user.email_signature || '';
			let is_online = "";
			if(frm.doc.is_online){
				is_online = " Online ";
			}
			let message = "<p>Dear " + frm.doc.contact_person_name + ",</p><p>Greeting from "+ frm.doc.company + "</p><p> This is regarding the telephonic conversation that we had" + ". The" + is_online + " Meeting has been scheduled on " + date + " at " + time + "</p><p>In case of Any Changes in your Schedule request you to inform us timely.</p><p></p>Thanks & Regards,<p>" + sign + "</p>";
			frm.set_value("invitation_message", message);
		}
	},

	party_type: function(frm){
		elevatemeet_party_labels(frm);
		frm.set_value('party','');
		frm.set_value('contact', '');
		frm.set_value('organisation', '');
		frm.set_value('contact_person_name', '');
		frm.set_value('mobile_no', '');
		frm.set_value('email_id', '');
		frm.set_value('invitation_message', '');
	},
	party: function(frm) {
		if(frm.doc.party){
			frm.trigger("get_party_details");
			frm.trigger("set_link_documents");
		}
	},
	set_link_documents: function(frm){
		if(frm.doc.party){
			if(frm.doc.party_type=="Lead"){
				frm.set_value("lead",frm.doc.party)
			}
			else if(frm.doc.party_type=="Customer"){
				frm.set_value("customer",frm.doc.party)
			}
			else if(frm.doc.party_type=="Opportunity"){
				frm.set_value("opportunity",frm.doc.party)
			}
		}		
	},
	get_party_details: function(frm){
		frappe.call({
			method:"meeting_management.meeting_management.doctype.meeting_schedule.meeting_schedule.get_party_details",
			args:{
				party: frm.doc.party,
				party_type: frm.doc.party_type
			},
			callback: function(r){
				if(r.message){
					frm.set_value('contact', r.message.contact_person);
					frm.set_value('contact_person_name', r.message.contact_display);
					frm.set_value('mobile_no', r.message.contact_mobile);
					frm.set_value('email_id', r.message.contact_email);
					frm.set_value('organisation', r.message.organisation);
				}
			}
		})
	},
	send_invitation: function(frm){
		if (frm.is_dirty()){
			frappe.throw("Please Save the Current Document and Then Proceed again")
		}
		else{
			// ElevateMeet: the invitation and calendar invite go to the client only from this button
			frappe.confirm(__('Email the invitation and calendar invite to {0}?', [frm.doc.email_id || __('the client')]), () => {
				frappe.call({ method: 'meeting_management.elevatemeet.send_to_client', args: { name: frm.doc.name } })
					.then((r) => { frappe.show_alert({ message: __('Sent to {0}', [(r.message || []).join(', ')]), indicator: 'green' }); frm.reload_doc(); });
			});
		}
	}
}));
// ElevateMeet (4 Dec 2026, user): Action Items > Responsible shows the employee's NAME, not the ID (3027).
// The link still stores the ID; only what is shown changes (Frappe shows a link's cached title when it has one).
function elevatemeet_responsible_names(frm) {
	const ids = [...new Set((frm.doc.actionables || []).map((r) => r.responsible).filter((x) => x && !frappe.utils.get_link_title("Employee", x)))];
	if (!ids.length) return;
	frappe.call({ method: "meeting_management.elevatemeet.employee_names", args: { ids }, type: "GET" }).then((r) => {
		Object.entries(r.message || {}).forEach(([id, name]) => frappe.utils.add_link_title("Employee", id, name));
		frm.refresh_field("actionables");
	});
}

frappe.ui.form.on("Meeting Schedule", {
	refresh: elevatemeet_responsible_names,
});

frappe.ui.form.on("Meeting Actionable", {
	responsible(frm) { elevatemeet_responsible_names(frm); },
});
