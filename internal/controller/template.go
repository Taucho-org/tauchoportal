package controller

import (
	"encoding/json"
	"html"
	"sort"
	"strings"
	"time"

	"tauchoportal/internal/i18n"
)

// WatchForTemplate represents a watched channel as prepared for template rendering
type WatchForTemplate struct {
	ID           string
	Name         string
	Platform     string
	ChannelID    string
	IsActive     bool
	Status       string
	ThumbnailUrl string
	LastStream   string
	StreamFilter WatchStreamFilter
}

// ChannelForTemplate represents a channel as prepared for template rendering
type ChannelForTemplate struct {
	ID       string
	Name     string
	Platform string
}

// EventFieldOption represents a single field from the event schema
type EventFieldOption struct {
	Name                    string
	Label                   string
	Exchangeable            bool
	ConditionParameter      string
	SourceCurrencyParameter string
	ExchangeRatePerUnit     float64
	ExchangeRateCurrency    string
	ExchangeRateApproximate bool
}

// ConditionForTemplate represents a condition as prepared for template rendering
type ConditionForTemplate struct {
	ID                 string
	Name               string
	EventType          string
	Filter             string
	ConditionLogic     string
	IsEnabled          bool
	LastTriggeredAt    string
	DeviceID           string
	DeviceAction       string
	DeviceActionParams string
	TriggeringDevice   string
	// RevertAfterSeconds > 0: the device changes back after that many seconds.
	RevertAfterSeconds int
}

// PageData contains all data needed to render a page
type PageData struct {
	CurrentChannel    *ChannelForTemplate
	Conditions        []ConditionForTemplate
	EventTypes        []string
	PlatformMeta      map[string]map[string]interface{}
	EventBadgeClass   map[string]string
	EventFieldOptions []EventFieldOption
}

// GetEventLabel returns the human-readable label for an event type, using i18n translations if available
func GetEventLabel(eventType, platform string, translator *i18n.Translator) string {
	if translator == nil {
		return capitalize(eventType)
	}
	// Try to get translated label from i18n
	translationKey := "event.type." + eventType
	translated := translator.T(translationKey)
	// If translation key wasn't found, i18n returns the key itself, so check if we got a translation
	if translated != translationKey {
		return translated
	}
	// Fallback to capitalize if no translation found
	return capitalize(eventType)
}

// FormatDateTime formats a date string for display, returning a fallback if empty
func FormatDateTime(dateStr, fallback string) string {
	if dateStr == "" || dateStr == "0001-01-01T00:00:00Z" {
		return fallback
	}
	// Parse and format the date
	t, err := time.Parse(time.RFC3339, dateStr)
	if err != nil {
		return fallback
	}
	return t.Format("2006-01-02")
}

// EscapeHTML escapes HTML special characters
func EscapeHTML(s string) string {
	return html.EscapeString(s)
}

// GetPlatformMetadata returns metadata for all supported platforms
// Icon data is fetched from the SVG files via icons.Get() in templates
func GetPlatformMetadata(cond Conditions) map[string]map[string]interface{} {
	metadata := cond.ListEventMetadata()
	platformMeta := make(map[string]map[string]interface{})
	for platform := range metadata.Providers {
		platformMeta[platform] = map[string]interface{}{
			"label": capitalize(platform),
		}
	}

	return platformMeta
}

// GetEventBadgeClasses returns CSS class mapping for event badge styling (hardcoded)
func GetEventBadgeClasses(cond Conditions) map[string]string {
	// Event badge classes are hardcoded since the API doesn't provide a general mapping
	return map[string]string{
		"comment":      "comment",
		"superchat":    "gift",
		"sticker":      "gift",
		"cheer":        "gift",
		"gift":         "gift",
		"member":       "follow",
		"follow":       "follow",
		"sub":          "follow",
		"nicoru":       "effect",
		"hype_train":   "stream",
		"raid":         "stream",
		"stream_start": "stream",
		"stream_end":   "stream",
		"like":         "comment",
		"reaction":     "comment",
		"viewer_join":  "follow",
	}
}

// GetEventFieldOptions returns available fields from the event schema with translated labels
func GetEventFieldOptions(cond Conditions, platform, eventType string, translator *i18n.Translator) []EventFieldOption {
	metadata := cond.GetEventMetadata(platform, eventType)

	var options []EventFieldOption
	fields := append([]EventSchemaField(nil), metadata.Fields...)
	sort.Slice(fields, func(i, j int) bool {
		return fields[i].Name < fields[j].Name
	})

	// Convert event metadata fields to options with platform-specific translations.
	for _, field := range fields {
		fieldName := field.Name
		if fieldName == "" {
			continue
		}
		label := field.Name
		if translator != nil {
			// A field can have different meanings on different platforms, so keep the
			// platform in the key: condition.schema.{platform}.{field}.label.
			translationKey := "condition.schema." + platform + "." + fieldName + ".label"
			translatedLabel := translator.T(translationKey)
			// If translation found (not the key itself), use it
			if translatedLabel != "" && translatedLabel != translationKey {
				label = translatedLabel
			} else if field.Description != "" {
				// The API description is the best fallback for newly added fields that
				// have not yet received a locale entry.
				label = field.Description
			}
		}
		options = append(options, EventFieldOption{
			Name:                    fieldName,
			Label:                   label,
			Exchangeable:            field.Exchangeable,
			ConditionParameter:      field.ConditionParameter,
			SourceCurrencyParameter: field.SourceCurrencyParameter,
			ExchangeRatePerUnit:     field.ExchangeRatePerUnit,
			ExchangeRateCurrency:    field.ExchangeRateCurrency,
			ExchangeRateApproximate: field.ExchangeRateApproximate,
		})
	}

	// Return options or empty slice if no parameters available
	return options
}

// capitalize returns a capitalized version of a string
func capitalize(s string) string {
	if len(s) == 0 {
		return s
	}
	return string(s[0]-32) + s[1:]
}

// ChannelDetailForTemplate represents a watch channel with all detail info
type ChannelDetailForTemplate struct {
	ID           string
	Name         string
	Platform     string
	ChannelID    string
	ThumbnailURL string
	IsActive     bool
	Status       string // "live", "offline", "paused"
	LastStreamAt string
	StreamFilter map[string]interface{}
	Conditions   []ConditionDetailForTemplate
}

// ConditionDetailForTemplate represents a condition for channel detail view
type ConditionDetailForTemplate struct {
	ID              string
	Name            string
	EventType       string
	IsEnabled       bool
	LastTriggeredAt string
}

// ChannelDetailPageData contains all data needed to render a channel detail page
type ChannelDetailPageData struct {
	CurrentChannel  *ChannelDetailForTemplate
	PlatformMeta    map[string]map[string]interface{}
	EventBadgeClass map[string]string
}

// DashboardPageData is an alias for the API response (pass it directly to template)
type DashboardPageData = DashboardStatsResponse

// PrepareDashboardPageData fetches dashboard data from the API endpoint
func PrepareDashboardPageData(api *API) *DashboardPageData {
	dashAPI := api.Dashboard
	result := dashAPI.GetDashboardStats()
	return &result
}

// ConditionsPageData contains all data needed to render a conditions page
type ConditionsPageData struct {
	CurrentChannel    *ChannelForTemplate
	Conditions        []ConditionForTemplate
	EventTypes        []string
	PlatformMeta      map[string]map[string]interface{}
	EventBadgeClass   map[string]string
	EventFieldOptions []EventFieldOption
}

// PrepareConditionsPageData prepares all data needed to render the conditions page
func PrepareConditionsPageData(api *API, channelID string) *ConditionsPageData {
	// Fetch current channel and all conditions
	watches := api.Watches.ListWatches()
	var currentChannel *ChannelForTemplate
	for _, w := range watches {
		if w.Id == channelID {
			currentChannel = &ChannelForTemplate{
				ID:       w.Id,
				Name:     w.Name,
				Platform: w.Platform,
			}
			break
		}
	}

	cond := api.Conditions
	condList := cond.ListConditions(channelID)

	// Get unique event types
	eventTypeMap := make(map[string]bool)
	for _, c := range condList {
		eventTypeMap[c.EventType] = true
	}
	var eventTypes []string
	for et := range eventTypeMap {
		eventTypes = append(eventTypes, et)
	}

	// Convert to template format
	conditions := make([]ConditionForTemplate, 0)
	deviceNames := make(map[string]string)
	groupNames := make(map[string]string)
	needsDeviceNames, needsGroupNames := false, false
	for _, c := range condList {
		needsDeviceNames = needsDeviceNames || c.DeviceId != ""
		needsGroupNames = needsGroupNames || c.DeviceGroupId != ""
	}
	if needsDeviceNames {
		for _, device := range api.Devices.ListDevices() {
			deviceNames[device.Id] = device.Name
		}
	}
	if needsGroupNames {
		for _, group := range api.DeviceGroups.ListDeviceGroups() {
			groupNames[group.Id] = group.Name
		}
	}
	for _, c := range condList {
		condLogicJSON, _ := json.Marshal(c.ConditionLogic)
		deviceActionParamsJSON, _ := json.Marshal(ConditionDeviceActionParams{
			"device_group_id":    c.DeviceGroupId,
			"device_action_body": c.DeviceActionBody,
			"template_id":        c.TemplateId,
		})
		triggeringDevice := groupNames[c.DeviceGroupId]
		if triggeringDevice == "" {
			triggeringDevice = deviceNames[c.DeviceId]
		}
		conditions = append(conditions, ConditionForTemplate{
			ID:                 c.Id,
			Name:               c.Name,
			EventType:          c.EventType,
			Filter:             c.Filter,
			ConditionLogic:     string(condLogicJSON),
			IsEnabled:          c.IsEnabled,
			LastTriggeredAt:    c.LastTriggeredAt,
			DeviceID:           c.DeviceId,
			DeviceAction:       c.DeviceAction,
			DeviceActionParams: string(deviceActionParamsJSON),
			TriggeringDevice:   triggeringDevice,
			RevertAfterSeconds: c.RevertAfterSeconds,
		})
	}

	return &ConditionsPageData{
		CurrentChannel:    currentChannel,
		Conditions:        conditions,
		EventTypes:        eventTypes,
		PlatformMeta:      GetPlatformMetadata(cond),
		EventBadgeClass:   GetEventBadgeClasses(cond),
		EventFieldOptions: []EventFieldOption{}, // Not used on conditions list page
	}
}

// PrepareChannelDetailPageData prepares all data needed to render the channel detail page
func PrepareChannelDetailPageData(api *API, channelID string) *ChannelDetailPageData {
	// Fetch current watch and conditions
	watches := api.Watches.ListWatches()
	var currentWatch *Watch
	for _, w := range watches {
		if w.Id == channelID {
			w2 := w
			currentWatch = &w2
			break
		}
	}

	if currentWatch == nil {
		cond := api.Conditions
		return &ChannelDetailPageData{
			PlatformMeta:    GetPlatformMetadata(cond),
			EventBadgeClass: GetEventBadgeClasses(cond),
		}
	}

	// Fetch conditions for this channel
	cond := api.Conditions
	condList := cond.ListConditions(channelID)

	conditions := make([]ConditionDetailForTemplate, 0)
	for _, c := range condList {
		conditions = append(conditions, ConditionDetailForTemplate{
			ID:              c.Id,
			Name:            c.Name,
			EventType:       c.EventType,
			IsEnabled:       c.IsEnabled,
			LastTriggeredAt: c.LastTriggeredAt,
		})
	}

	return &ChannelDetailPageData{
		CurrentChannel: &ChannelDetailForTemplate{
			ID:           currentWatch.Id,
			Name:         currentWatch.Name,
			Platform:     currentWatch.Platform,
			ChannelID:    currentWatch.ChannelId,
			ThumbnailURL: currentWatch.ThumbnailUrl,
			IsActive:     currentWatch.IsActive,
			Status:       currentWatch.Status,
			LastStreamAt: currentWatch.LastStreamAt,
			StreamFilter: map[string]interface{}{
				"require_title_contains":       currentWatch.StreamFilter.RequireTitleContains,
				"skip_if_title_contains":       currentWatch.StreamFilter.SkipIfTitleContains,
				"skip_if_description_contains": currentWatch.StreamFilter.SkipIfDescriptionContains,
			},
			Conditions: conditions,
		},
		PlatformMeta:    GetPlatformMetadata(cond),
		EventBadgeClass: GetEventBadgeClasses(cond),
	}
}

// DeviceForTemplate represents a device prepared for template rendering
type DeviceForTemplate struct {
	ID               string            `json:"id"`
	Name             string            `json:"name"`
	Brand            string            `json:"brand"`
	ProductID        string            `json:"product_id"`
	ProductName      string            `json:"product_name"`
	Room             string            `json:"room"`
	Status           string            `json:"status"` // "online", "offline"
	IsConfigured     bool              `json:"is_configured"`
	BrandColor       string            `json:"brand_color"`
	BrandLogo        string            `json:"brand_logo"`
	SupportedActions []string          `json:"supported_actions"`
	Capabilities     []string          `json:"capabilities"`
	DeviceIdentifier map[string]string `json:"device_identifier"`
	DeviceGroupID    string            `json:"device_group_id"`
	// GroupKey identifies which devices can be grouped together (same brand + same product
	// capabilities). Empty means the device cannot be grouped (custom or unknown actions).
	GroupKey string `json:"group_key"`
	// RequiresBridge: the device only works on the local network and runs
	// through a Taucho Bridge (none can be paired yet, so it cannot run).
	RequiresBridge bool `json:"requires_bridge"`
	// BridgeID / BridgeName: the Taucho Bridge a LAN device runs through.
	BridgeID   string `json:"bridge_id"`
	BridgeName string `json:"bridge_name"`
	// CloudRoute: "hue_cloud" when a Hue device runs through the user's Hue
	// account instead of a Taucho Bridge.
	CloudRoute string `json:"cloud_route"`
	// Groupable is true when at least one other device shares this device's GroupKey
	Groupable bool `json:"groupable"`
}

// DeviceGroupKey returns the grouping compatibility key for a device: devices are groupable only
// when they share the same brand and exactly the same set of actions, so that one action can be
// sent to every device in the group. Pass DeviceGroupActions(...) as supportedActions.
// Must stay in sync with deviceGroupKey() in devices.js.
// DeviceGroupActions is what decides a device's actions: its product's capabilities (the template
// categories it can run). supported_actions is the legacy fallback; the catalog batch writes the
// same default list for every product, so it cannot tell a plug from a color light.
// Must stay in sync with deviceGroupActions() in devices.js.
func DeviceGroupActions(capabilities, supportedActions []string) []string {
	if len(capabilities) > 0 {
		return capabilities
	}
	return supportedActions
}

func DeviceGroupKey(brand string, supportedActions []string) string {
	if brand == "" || brand == "custom" || len(supportedActions) == 0 {
		return ""
	}
	seen := make(map[string]bool, len(supportedActions))
	actions := make([]string, 0, len(supportedActions))
	for _, a := range supportedActions {
		if a != "" && !seen[a] {
			seen[a] = true
			actions = append(actions, a)
		}
	}
	if len(actions) == 0 {
		return ""
	}
	sort.Strings(actions)
	return brand + "|" + strings.Join(actions, ",")
}

// DeviceGroupForTemplate represents a device group with its member devices for template rendering
type DeviceGroupForTemplate struct {
	ID              string              `json:"id"`
	Name            string              `json:"name"`
	DeviceTargeting string              `json:"device_targeting"` // "ALL" | "ROUND_ROBIN" | "USER_AFFINITY"
	ConcurrencyMode string              `json:"concurrency_mode"` // "exclusive" | "queued"
	Devices         []DeviceForTemplate `json:"devices"`
	// GroupKey is the compatibility key of the group's devices (taken from its first device)
	GroupKey string `json:"group_key"`
	// CanAddMore is true when compatible devices exist outside this group
	CanAddMore bool `json:"can_add_more"`
}

// PrepareDeviceGroupsPageData fetches the user's device groups and distributes devices into them.
// A device whose device_group_id does not match any existing group (e.g. the group was deleted)
// is treated as ungrouped, and its DeviceGroupID is cleared in the passed slice.
func PrepareDeviceGroupsPageData(api *API, devices []DeviceForTemplate) ([]DeviceGroupForTemplate, []DeviceForTemplate) {
	groups := api.DeviceGroups.ListDeviceGroups()

	groupsForTemplate := make([]DeviceGroupForTemplate, 0, len(groups))
	indexByID := make(map[string]int, len(groups))
	for _, g := range groups {
		if g.Id == "" {
			continue
		}
		indexByID[g.Id] = len(groupsForTemplate)
		groupsForTemplate = append(groupsForTemplate, DeviceGroupForTemplate{
			ID:              g.Id,
			Name:            g.Name,
			DeviceTargeting: g.DeviceTargeting,
			ConcurrencyMode: g.ConcurrencyMode,
			Devices:         []DeviceForTemplate{},
		})
	}

	ungrouped := []DeviceForTemplate{}
	for i := range devices {
		if idx, ok := indexByID[devices[i].DeviceGroupID]; ok && devices[i].DeviceGroupID != "" {
			groupsForTemplate[idx].Devices = append(groupsForTemplate[idx].Devices, devices[i])
			continue
		}
		devices[i].DeviceGroupID = ""
		ungrouped = append(ungrouped, devices[i])
	}

	return groupsForTemplate, ungrouped
}

// SplitDevicesForDisplay implements the "grouping by default" display rule: every device normally
// owns an implicit single-device group, which is presented as a plain device. Only groups with two or
// more devices are shown as groups. Standalone devices keep the original device order.
func SplitDevicesForDisplay(devices []DeviceForTemplate, groups []DeviceGroupForTemplate) ([]DeviceGroupForTemplate, []DeviceForTemplate) {
	keyCount := map[string]int{}
	for _, d := range devices {
		if d.GroupKey != "" {
			keyCount[d.GroupKey]++
		}
	}

	multiGroups := []DeviceGroupForTemplate{}
	multiGroupIDs := map[string]bool{}
	for _, g := range groups {
		if len(g.Devices) >= 2 {
			g.GroupKey = g.Devices[0].GroupKey
			inGroup := 0
			for _, d := range g.Devices {
				if d.GroupKey == g.GroupKey {
					inGroup++
				}
			}
			g.CanAddMore = g.GroupKey != "" && keyCount[g.GroupKey] > inGroup
			multiGroups = append(multiGroups, g)
			multiGroupIDs[g.ID] = true
		}
	}

	standalone := []DeviceForTemplate{}
	for _, d := range devices {
		if d.DeviceGroupID == "" || !multiGroupIDs[d.DeviceGroupID] {
			standalone = append(standalone, d)
		}
	}
	return multiGroups, standalone
}

// BrandForTemplate represents a device brand for template rendering
type BrandForTemplate struct {
	ID                            string                         `json:"id"`
	Name                          string                         `json:"name"`
	IsConnected                   bool                           `json:"is_connected"`
	LogoURL                       string                         `json:"logo_url"`
	BrandColor                    string                         `json:"brand_color"`
	AffiliateURL                  string                         `json:"affiliate_url"`
	Icon                          string                         `json:"icon"`
	CredentialFields              []CredentialField              `json:"credential_fields"`
	DeviceIdentificationRequireds []DeviceIdentificationRequired `json:"device_identification_required"`
	DocsUrl                       string                         `json:"docs_url"`
	DocsLabel                     string                         `json:"docs_label"`
	SortOrder                     int                            `json:"sort_order"`
}

func credentialFieldsForTemplate(fields []BrandCredentialField) []CredentialField {
	result := make([]CredentialField, 0, len(fields))
	for _, field := range fields {
		result = append(result, CredentialField{
			Id:          field.Id,
			Label:       field.Label,
			Type:        field.Type,
			Help:        field.Help,
			Placeholder: field.Placeholder,
		})
	}
	return result
}

func stringValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// DevicesPageData contains all data needed to render the devices page
type DevicesPageData struct {
	Devices      []DeviceForTemplate
	Brands       map[string]*BrandForTemplate
	BrandsSorted []*BrandForTemplate
	BrandIDs     []string
}

// PrepareDevicesPageData prepares all data needed to render the devices page
func PrepareDevicesPageData(api *API, brandList []CatalogBrand, connectedBrands []MyConnectedBrand) *DevicesPageData {
	devices := api.Devices.ListDevices()
	devicesForTemplate := make([]DeviceForTemplate, 0)

	connectedBrandIDs := make(map[string]bool, len(connectedBrands))
	for _, brand := range connectedBrands {
		connectedBrandIDs[brand.ID] = brand.IsConnected
	}

	// Fetch all active brands from catalog
	brandsMap := make(map[string]*BrandForTemplate)
	brandsSorted := make([]*BrandForTemplate, 0)

	// Build brands map for quick lookup and sorted slice
	sort.Slice(brandList, func(i, j int) bool {
		return brandList[i].SortOrder < brandList[j].SortOrder
	})
	for _, b := range brandList {
		brandForTemplate := &BrandForTemplate{
			ID:                            b.ID,
			Name:                          b.Name,
			IsConnected:                   connectedBrandIDs[b.ID],
			LogoURL:                       stringValue(b.LogoURL),
			BrandColor:                    stringValue(b.BrandColor),
			AffiliateURL:                  stringValue(b.AffiliateURL),
			Icon:                          stringValue(b.Icon),
			CredentialFields:              credentialFieldsForTemplate(b.CredentialFields),
			DocsUrl:                       stringValue(b.DocsURL),
			DocsLabel:                     stringValue(b.DocsLabel),
			SortOrder:                     b.SortOrder,
			DeviceIdentificationRequireds: b.DeviceIdentificationRequireds,
		}
		brandsMap[b.ID] = brandForTemplate
		brandsSorted = append(brandsSorted, brandForTemplate)
	}

	// Convert devices to template format
	for _, dev := range devices {
		brand := brandsMap[dev.Brand]
		productName := dev.ProductName
		if productName == "" {
			productName = dev.ProductId
		}

		brandColor := "#888888"
		brandLogo := ""
		if brand != nil {
			brandLogo = brand.LogoURL
			if brand.BrandColor != "" {
				brandColor = brand.BrandColor
			}
		}

		// Use device identifiers directly as a map.
		deviceIdentifier := dev.DeviceIdentifier
		if deviceIdentifier == nil {
			deviceIdentifier = make(map[string]string)
		}
		devicesForTemplate = append(devicesForTemplate, DeviceForTemplate{
			ID:               dev.Id,
			Name:             dev.Name,
			Brand:            dev.Brand,
			ProductID:        dev.ProductId,
			ProductName:      productName,
			Room:             dev.Room,
			Status:           dev.Status,
			IsConfigured:     dev.IsConfigured,
			BrandColor:       brandColor,
			BrandLogo:        brandLogo,
			SupportedActions: dev.SupportedActions,
			Capabilities:     dev.Capabilities,
			DeviceIdentifier: deviceIdentifier,
			DeviceGroupID:    dev.DeviceGroupId,
			GroupKey:         DeviceGroupKey(dev.Brand, DeviceGroupActions(dev.Capabilities, dev.SupportedActions)),
			RequiresBridge:   dev.RequiresBridge,
			BridgeID:         dev.BridgeId,
			BridgeName:       dev.BridgeName,
			CloudRoute:       dev.CloudRoute,
		})
	}

	keyCount := map[string]int{}
	for _, d := range devicesForTemplate {
		if d.GroupKey != "" {
			keyCount[d.GroupKey]++
		}
	}
	for i := range devicesForTemplate {
		devicesForTemplate[i].Groupable = keyCount[devicesForTemplate[i].GroupKey] >= 2
	}

	return &DevicesPageData{
		Devices:      devicesForTemplate,
		Brands:       brandsMap,
		BrandsSorted: brandsSorted,
		BrandIDs:     getBrandIDsFromDevices(devicesForTemplate),
	}
}

// Helper function to extract unique brand IDs from devices in order of appearance
func getBrandIDsFromDevices(devices []DeviceForTemplate) []string {
	seen := make(map[string]bool)
	var brandIDs []string

	for _, dev := range devices {
		if !seen[dev.Brand] {
			brandIDs = append(brandIDs, dev.Brand)
			seen[dev.Brand] = true
		}
	}

	return brandIDs
}

// ChannelsPageData contains all data needed to render the channels list page
type ChannelsPageData struct {
	Watches      []WatchForTemplate
	PlatformMeta map[string]map[string]interface{}
}

// PrepareChannelsPageData prepares all data needed to render the channels list page
func PrepareChannelsPageData(api *API) *ChannelsPageData {
	// Fetch all watches
	watches := api.Watches.ListWatches()

	watchesForTemplate := make([]WatchForTemplate, 0)
	for _, w := range watches {
		lastStream := FormatDateTime(w.LastStreamAt, "Never")
		watchesForTemplate = append(watchesForTemplate, WatchForTemplate{
			ID:           w.Id,
			Name:         w.Name,
			Platform:     w.Platform,
			ChannelID:    w.ChannelId,
			IsActive:     w.IsActive,
			Status:       w.Status,
			ThumbnailUrl: w.ThumbnailUrl,
			LastStream:   lastStream,
			StreamFilter: w.StreamFilter,
		})
	}

	return &ChannelsPageData{
		Watches:      watchesForTemplate,
		PlatformMeta: GetPlatformMetadata(api.Conditions),
	}
}

// ConditionPageData contains all data needed to render the condition logic page
type ConditionPageData struct {
	CurrentChannel      *ChannelForTemplate
	Condition           *ConditionForTemplate
	PlatformMeta        map[string]map[string]interface{}
	EventFieldOptions   []EventFieldOption
	ConditionTemplates  []ConditionTemplate
	ConditionProperties []EventSchemaField
}

// PrepareConditionPageData prepares all data needed to render a single condition logic page
func PrepareConditionPageData(api *API, channelID, conditionID string, translator *i18n.Translator) *ConditionPageData {
	// Fetch current channel
	watches := api.Watches.ListWatches()
	var currentChannel *ChannelForTemplate
	for _, w := range watches {
		if w.Id == channelID {
			currentChannel = &ChannelForTemplate{
				ID:       w.Id,
				Name:     w.Name,
				Platform: w.Platform,
			}
			break
		}
	}

	// Fetch specific condition
	cond := api.Conditions
	condition := cond.GetCondition(conditionID)

	condLogicJSON, _ := json.Marshal(condition.ConditionLogic)
	deviceActionParamsJSON, _ := json.Marshal(ConditionDeviceActionParams{
		"device_group_id":    condition.DeviceGroupId,
		"device_action_body": condition.DeviceActionBody,
		"template_id":        condition.TemplateId,
	})
	condForTemplate := &ConditionForTemplate{
		ID:                 condition.Id,
		Name:               condition.Name,
		EventType:          condition.EventType,
		Filter:             condition.Filter,
		ConditionLogic:     string(condLogicJSON),
		IsEnabled:          condition.IsEnabled,
		LastTriggeredAt:    condition.LastTriggeredAt,
		DeviceID:           condition.DeviceId,
		DeviceAction:       condition.DeviceAction,
		DeviceActionParams: string(deviceActionParamsJSON),
		RevertAfterSeconds: condition.RevertAfterSeconds,
	}

	// Fetch condition templates for this event type
	eventMeta := api.EventMetadata
	templatesResponse := eventMeta.GetTemplatesForEvent(currentChannel.Platform, condition.EventType)

	return &ConditionPageData{
		CurrentChannel:     currentChannel,
		Condition:          condForTemplate,
		PlatformMeta:       GetPlatformMetadata(cond),
		EventFieldOptions:  GetEventFieldOptions(cond, currentChannel.Platform, condition.EventType, translator),
		ConditionTemplates: templatesResponse.Templates,
		//		ConditionProperties:     templatesResponse.Properties,
	}
}
