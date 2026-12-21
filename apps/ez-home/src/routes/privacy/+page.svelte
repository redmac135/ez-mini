<script lang="ts">
	import { CONTACT_EMAIL, PRIVACY_EFFECTIVE_DATE } from '$lib/apps';
</script>

<svelte:head>
	<title>Privacy policy · ez-mini</title>
	<meta name="description" content="How ez-mini handles your data." />
</svelte:head>

<p class="back"><a href="/">ez-mini</a></p>

<article>
	<h1>Privacy policy</h1>
	<p class="date">Effective {PRIVACY_EFFECTIVE_DATE}</p>

	<p>
		ez-mini is a set of small apps, Blank, Repeat and Journey among them, made by Ethan Zhao. This
		policy covers the apps, this site at mini.ethanzhao.ca and the API at mini.api.ethanzhao.ca.
		"We" means Ethan Zhao.
	</p>

	<h2>Without an account</h2>
	<p>
		The apps are local-first. What you write is saved in your browser's storage on your device
		(IndexedDB and localStorage) and is not sent to us until you sign in.
	</p>

	<h2>Your account</h2>
	<p>
		You can sign in with a code sent to your email, or with GitHub, Microsoft or Google. Accounts are
		run by Supabase. We receive your email address and, from the provider you choose, the basic
		profile details it shares, such as your name, profile picture link and account ID. We use them
		only to sign you in, to let you link more than one sign-in method, and to show your account in
		Profile.
	</p>
	<p>
		With Google, we ask only for your basic profile and email address (the <code>openid</code>,
		<code>email</code> and <code>profile</code> scopes). We don't access your Gmail, Drive, contacts
		or any other Google data. ez-mini's use and transfer of information received from Google APIs
		adheres to the
		<a href="https://developers.google.com/terms/api-services-user-data-policy"
			>Google API Services User Data Policy</a
		>, including the Limited Use requirements.
	</p>

	<h2>What syncs when you sign in</h2>
	<ul>
		<li>
			<strong>Blank:</strong> your pages and their edit history, sharing settings and links, the email
			addresses you invite, your username and display name, and which page you last had open.
		</li>
		<li><strong>Repeat:</strong> your habits and the days you completed them.</li>
		<li><strong>Journey:</strong> your journal entries.</li>
	</ul>
	<p>
		This data passes through our API on Cloudflare and is stored in a Supabase database so it can
		sync between your devices. It is not end-to-end encrypted. We look at it only when we need to
		run or fix the service, or when you ask us to.
	</p>

	<h2>Sharing</h2>
	<p>
		When you share a Blank page, the people you choose can see it. A public page can be read by
		anyone with its address, and an unlisted link by anyone who has that link. People you invite by
		email get an email from us. While you edit a shared page, others on it see your display name and
		cursor. Visitors who aren't signed in get a random anonymous name and device ID.
	</p>

	<h2>Cookies and browser storage</h2>
	<p>
		The API sets two cookies on mini.api.ethanzhao.ca: a random device ID and your current sign-in
		session. Both last up to 90 days and are used only to keep you signed in. The apps keep your
		data and settings in your browser's storage. We use no advertising, analytics or tracking
		cookies or scripts, and this site sets no cookies.
	</p>

	<h2>Services we use</h2>
	<ul>
		<li>
			<strong>Supabase</strong> runs accounts and the database and sends sign-in emails.
		</li>
		<li>
			<strong>Cloudflare</strong> hosts the apps, this site and the API. It keeps request logs, which
			include IP addresses, and we use IP addresses to limit abusive traffic.
		</li>
		<li><strong>GitHub, Microsoft and Google</strong>, when you choose them to sign in.</li>
		<li>
			<strong>Google Fonts</strong> serves the font the apps and this site use, so Google receives
			your IP address and browser details when a page loads.
		</li>
	</ul>
	<p>
		These services may process data in countries other than yours. We don't sell your data, share
		it with advertisers or use it for advertising.
	</p>

	<h2>Keeping and deleting your data</h2>
	<p>
		Sign-in sessions end 90 days after you last use them. Signing out of Blank removes that account's
		pages from your device, and clearing your browser's site data removes everything an app saved
		there. Blank can export your pages as a file at any time.
	</p>
	<p>
		To delete your account and the data synced to it, email
		<a href="mailto:{CONTACT_EMAIL}">{CONTACT_EMAIL}</a>. We'll delete it and let you know when it's done. Encrypted
		database backups taken before updates may keep deleted data until those backups expire.
	</p>

	<h2>Children</h2>
	<p>ez-mini is not meant for children under 13, and we don't knowingly collect their data.</p>

	<h2>Changes</h2>
	<p>
		If this policy changes, we'll update this page and the date at the top.
	</p>

	<h2>Contact</h2>
	<p>
		Questions about your data: <a href="mailto:{CONTACT_EMAIL}">{CONTACT_EMAIL}</a>.
	</p>
</article>

<style>
	.back {
		margin: 0 0 2rem;
		font-size: var(--font-size-md);
	}

	h1 {
		margin: 0;
		font-size: 1.6rem;
	}

	.date {
		margin: 0.25rem 0 2rem;
		color: var(--color-muted);
		font-size: var(--font-size-md);
	}

	h2 {
		margin: 2rem 0 0.5rem;
		font-size: 1.05rem;
	}

	p,
	li {
		font-size: var(--font-size-xl);
	}

	ul {
		padding-left: 1.25rem;
	}

	li + li {
		margin-top: 0.4rem;
	}

	code {
		padding: 0 0.2rem;
		border-radius: 0.2rem;
		background: var(--color-code);
	}
</style>
