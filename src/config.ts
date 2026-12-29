import type {
	CommentsConfig,
	ExpressiveCodeConfig,
	LicenseConfig,
	NavBarConfig,
	ProfileConfig,
	SiteConfig,
} from "./types/config";

export const siteConfig: SiteConfig = {
	title: "Arkiri",
	subtitle: "blog",
	lang: "en", // Language code, e.g. 'en', 'zh_CN', 'ja', etc.
	banner: {
		enable: false,
		src: "", // Relative to the /src directory. Relative to the /public directory if it starts with '/'
		position: "center", // Equivalent to object-position, only supports 'top', 'center', 'bottom'. 'center' by default
		credit: {
			enable: false, // Display the credit text of the banner image
			text: "", // Credit text to be displayed
			url: "", // (Optional) URL link to the original artwork or artist's page
		},
	},
	ogImage: "", // Default Open Graph / Twitter image (relative to /src, /public if starting with '/', or http(s):// URL)
	toc: {
		enable: true, // Display the table of contents on the right side of the post
		depth: 2, // Maximum heading depth to show in the table, from 1 to 3
	},
	favicon: [
		// Leave this array empty to use the default favicon
		// {
		//   src: '/favicon/icon.png',    // Path of the favicon, relative to the /public directory
		//   theme: 'light',              // (Optional) Either 'light' or 'dark', set only if you have different favicons for light and dark mode
		//   sizes: '32x32',              // (Optional) Size of the favicon, set only if you have favicons of different sizes
		// }
	],
};

export const navBarConfig: NavBarConfig = {
	links: [
		{ name: "Blog", url: "/blog/" },
		{ name: "Notes", url: "/notes/" },
		{ name: "Projects", url: "/projects/" },
		{ name: "Links", url: "/links/" },
		{ name: "About", url: "/about/" },
	],
};

export const profileConfig: ProfileConfig = {
	avatar: "assets/images/profile-avatar.png",
	name: "Arkiri",
	bio: "",
	links: [
		{
			name: "GitHub",
			icon: "fa6-brands:github",
			url: "https://github.com/Carlorine/Arkiri",
		},
	],
};

export const licenseConfig: LicenseConfig = {
	enable: true,
	name: "CC BY-NC-SA 4.0",
	url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
};

export const commentsConfig: CommentsConfig = {
	enable: false,
	// To enable Giscus, replace `enable: false` with:
	// enable: true,
	// provider: "giscus",
	// repo: "owner/repo",
	// repoId: "R_...",
	// category: "Announcements",
	// categoryId: "DIC_...",
	// mapping: "pathname",
	// reactionsEnabled: true,
	// inputPosition: "bottom",
	// lang: "zh-CN",
	//
	// To enable Waline, replace `enable: false` with:
	// enable: true,
	// provider: "waline",
	// serverURL: "https://your-waline-server.example.com",
	// pageview: true,
	// reaction: true,
	// lang: "zh-CN",
};

export const expressiveCodeConfig: ExpressiveCodeConfig = {
	// Note: Some styles (such as background color) are being overridden, see the astro.config.mjs file.
	lightTheme: "github-light",
	theme: "github-dark",
};
