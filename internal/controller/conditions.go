package controller

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
)

type Conditions struct{ s *session }

type EventSchemaField struct {
	Name                    string  `json:"name"`
	Type                    string  `json:"type"`
	Description             string  `json:"description"`
	Optional                bool    `json:"optional"`
	Exchangeable            bool    `json:"exchangeable"`
	ConditionParameter      string  `json:"condition_parameter"`
	SourceCurrencyParameter string  `json:"source_currency_parameter"`
	ExchangeRatePerUnit     float64 `json:"exchange_rate_per_unit"`
	ExchangeRateCurrency    string  `json:"exchange_rate_currency"`
	ExchangeRateApproximate bool    `json:"exchange_rate_approximate"`
}

type EventSchemaFields []EventSchemaField

func (fields *EventSchemaFields) UnmarshalJSON(data []byte) error {
	var fieldList []EventSchemaField
	if err := json.Unmarshal(data, &fieldList); err == nil {
		*fields = fieldList
		return nil
	}

	var fieldsByName map[string]EventSchemaField
	if err := json.Unmarshal(data, &fieldsByName); err != nil {
		return err
	}
	fieldList = make([]EventSchemaField, 0, len(fieldsByName))
	for name, field := range fieldsByName {
		if field.Name == "" {
			field.Name = name
		}
		fieldList = append(fieldList, field)
	}
	*fields = fieldList
	return nil
}

type EventMetadataResponse struct {
	Platform  string            `json:"platform"`
	EventType string            `json:"event_type"`
	Fields    EventSchemaFields `json:"fields"`
}

type EventMetadataProvider struct {
	Events []string `json:"events"`
}

type AllEventMetadataResponse struct {
	Providers map[string]EventMetadataProvider `json:"providers"`
}

type PlatformEventMetadataResponse struct {
	Platform string   `json:"platform"`
	Events   []string `json:"events"`
}

type ConditionLogic struct {
	Operator      string           `json:"Operator"`
	Variables     []string         `json:"Variables"`
	SubConditions []ConditionLogic `json:"SubConditions"`
}

type ConditionDeviceActionParams map[string]interface{}

type ConditionTestDeviceActionParams struct {
	Color         string  `json:"color"`
	DurationMs    *int    `json:"duration_ms"`
	ComputedValue *string `json:"computed_value"`
}

type Condition struct {
	TemplateId         *string                     `json:"template_id"`
	Id                 string                      `json:"id"`
	WatchId            string                      `json:"watch_id"`
	Name               string                      `json:"name"`
	EventType          string                      `json:"event_type"`
	Filter             string                      `json:"filter"`
	ConditionLogic     ConditionLogic              `json:"condition_logic"`
	IsEnabled          bool                        `json:"is_enabled"`
	DeviceId           string                      `json:"device_id"`
	DeviceAction       string                      `json:"device_action"`
	DeviceActionParams ConditionDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}      `json:"device_action_body,omitempty"`
	DeviceGroupId      string                      `json:"device_group_id"`
	RevertAfterSeconds int                         `json:"revert_after_seconds"`
	LastTriggeredAt    string                      `json:"last_triggered_at"`
	CreatedAt          string                      `json:"created_at"`
	UpdatedAt          string                      `json:"updated_at"`
}

var conditionTemplateIDPattern = regexp.MustCompile(`^[0-9]*[1-9][0-9]*$`)

func (c *Condition) UnmarshalJSON(data []byte) error {
	type conditionAlias Condition
	var condition conditionAlias
	response := struct {
		*conditionAlias
		TemplateId *json.Number `json:"template_id"`
	}{conditionAlias: &condition}
	if err := json.Unmarshal(data, &response); err != nil {
		return fmt.Errorf("decode condition: %w", err)
	}
	if response.TemplateId != nil {
		id := response.TemplateId.String()
		if !conditionTemplateIDPattern.MatchString(id) {
			return fmt.Errorf("invalid condition template_id: %q", response.TemplateId.String())
		}
		condition.TemplateId = &id
	}
	*c = Condition(condition)
	return nil
}

type ListConditionsResponse []Condition
type GetConditionResponse = Condition
type CreateConditionResponse = Condition
type UpdateConditionResponse = Condition

type CreateConditionRequest struct {
	TemplateId         *string                     `json:"template_id"`
	WatchId            string                      `json:"watch_id"`
	Name               string                      `json:"name"`
	EventType          string                      `json:"event_type"`
	Filter             string                      `json:"filter"`
	ConditionLogic     ConditionLogic              `json:"condition_logic"`
	IsEnabled          bool                        `json:"is_enabled"`
	DeviceId           string                      `json:"device_id"`
	DeviceAction       string                      `json:"device_action"`
	DeviceActionParams ConditionDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}      `json:"device_action_body,omitempty"`
	DeviceGroupId      string                      `json:"device_group_id"`
}

type UpdateConditionRequest struct {
	TemplateId         *string                     `json:"template_id"`
	Name               string                      `json:"name"`
	EventType          string                      `json:"event_type"`
	Filter             string                      `json:"filter"`
	ConditionLogic     ConditionLogic              `json:"condition_logic"`
	IsEnabled          bool                        `json:"is_enabled"`
	DeviceId           string                      `json:"device_id"`
	DeviceAction       string                      `json:"device_action"`
	DeviceActionParams ConditionDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}      `json:"device_action_body,omitempty"`
	DeviceGroupId      string                      `json:"device_group_id"`
}

type DeleteConditionResponse struct {
	Status string `json:"status"`
}

type ConditionTestEventRaw struct {
	PurchaseAmountMicros int64 `json:"purchase_amount_micros"`
}

type ConditionTestEvent struct {
	Id             string                `json:"id"`
	UserId         int                   `json:"user_id"`
	WatchTargetId  string                `json:"watch_target_id"`
	StreamEventId  string                `json:"stream_event_id"`
	Platform       string                `json:"platform"`
	EventType      string                `json:"event_type"`
	SenderId       string                `json:"sender_id"`
	SenderName     string                `json:"sender_name"`
	SenderAvatar   string                `json:"sender_avatar"`
	Message        string                `json:"message"`
	AmountValue    int                   `json:"amount_value"`
	AmountCurrency string                `json:"amount_currency"`
	AmountDisplay  string                `json:"amount_display"`
	IsMember       bool                  `json:"is_member"`
	IsMod          bool                  `json:"is_mod"`
	Badges         []string              `json:"badges"`
	Raw            ConditionTestEventRaw `json:"raw"`
	ReceivedAt     string                `json:"received_at"`
	CreatedAt      string                `json:"created_at"`
}

type TestDraftConditionLogicRequest struct {
	TemplateId         *string                     `json:"template_id"`
	ConditionLogic     ConditionLogic              `json:"condition_logic"`
	TestEvent          ConditionTestEvent          `json:"test_event"`
	DeviceId           string                      `json:"device_id"`
	DeviceAction       string                      `json:"device_action"`
	DeviceActionParams ConditionDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}      `json:"device_action_body,omitempty"`
	DeviceGroupId      string                      `json:"device_group_id"`
	TriggerRealDevice  bool                        `json:"trigger_real_device"`
}

type TestDraftConditionLogicResponse struct {
	Matched            bool                            `json:"matched"`
	ComputedValues     []string                        `json:"computed_values"`
	DeviceId           string                          `json:"device_id"`
	DeviceAction       string                          `json:"device_action"`
	DeviceActionParams ConditionTestDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}          `json:"device_action_body,omitempty"`
	DeviceGroupId      string                          `json:"device_group_id"`
	ResolvedActionBody map[string]interface{}          `json:"resolved_action_body,omitempty"`
	WouldTrigger       bool                            `json:"would_trigger"`
}

type TestSavedConditionRequest struct {
	TestEvent         ConditionTestEvent `json:"test_event"`
	TriggerRealDevice bool               `json:"trigger_real_device"`
}

type TestSavedConditionResponse struct {
	ConditionId        string                          `json:"condition_id"`
	ConditionName      string                          `json:"condition_name"`
	Matched            bool                            `json:"matched"`
	ComputedValues     []string                        `json:"computed_values"`
	DeviceId           string                          `json:"device_id"`
	DeviceAction       string                          `json:"device_action"`
	DeviceActionParams ConditionTestDeviceActionParams `json:"device_action_params"`
	DeviceActionBody   map[string]interface{}          `json:"device_action_body,omitempty"`
	DeviceGroupId      string                          `json:"device_group_id"`
	ResolvedActionBody map[string]interface{}          `json:"resolved_action_body,omitempty"`
	WouldTrigger       bool                            `json:"would_trigger"`
}

type TestAllConditionsRequest struct {
	WatchTargetId     string             `json:"watch_target_id"`
	TestEvent         ConditionTestEvent `json:"test_event"`
	TriggerRealDevice bool               `json:"trigger_real_device"`
}

type TestAllConditionsResponse struct {
	TotalConditions int                          `json:"total_conditions"`
	Matched         int                          `json:"matched"`
	Triggered       int                          `json:"triggered"`
	Errors          int                          `json:"errors"`
	Results         []TestSavedConditionResponse `json:"results"`
}

func (ctl Conditions) ListConditions(watchId string) ListConditionsResponse {
	path := "/conditions"
	if watchId != "" {
		path += "?watch_id=" + url.QueryEscape(watchId)
	}

	var result ListConditionsResponse
	ctl.s.apiRequest(&result, http.MethodGet, path)
	return result
}

func (ctl Conditions) GetCondition(id string) GetConditionResponse {
	var result GetConditionResponse
	ctl.s.apiRequest(&result, http.MethodGet, "/conditions/get?id="+url.QueryEscape(id))
	return result
}

func (ctl Conditions) CreateCondition(request CreateConditionRequest) CreateConditionResponse {
	var result CreateConditionResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/conditions", request)
	return result
}

func (ctl Conditions) UpdateCondition(id string, request UpdateConditionRequest) UpdateConditionResponse {
	var result UpdateConditionResponse
	ctl.s.apiRequest(&result, http.MethodPatch, "/conditions/update?id="+url.QueryEscape(id), request)
	return result
}

func (ctl Conditions) DeleteCondition(id string) DeleteConditionResponse {
	var result DeleteConditionResponse
	ctl.s.apiRequest(&result, http.MethodDelete, "/conditions?id="+url.QueryEscape(id))
	return result
}

func (ctl Conditions) TestDraftConditionLogic(request TestDraftConditionLogicRequest) TestDraftConditionLogicResponse {
	var result TestDraftConditionLogicResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/conditions/test-draft", request)
	return result
}

func (ctl Conditions) TestSavedCondition(id string, request TestSavedConditionRequest) TestSavedConditionResponse {
	var result TestSavedConditionResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/conditions/"+url.PathEscape(id)+"/test", request)
	return result
}

func (ctl Conditions) TestAllConditions(request TestAllConditionsRequest) TestAllConditionsResponse {
	var result TestAllConditionsResponse
	ctl.s.apiRequest(&result, http.MethodPost, "/conditions/test-all", request)
	return result
}

// ListEventMetadata fetches all providers and supported event types from the API
func (ctl Conditions) ListEventMetadata() AllEventMetadataResponse {
	var result AllEventMetadataResponse
	ctl.s.apiRequest(&result, http.MethodGet, "/event-metadata")
	return result
}

// ListEventTypes fetches supported event types for a platform from the API
func (ctl Conditions) ListEventTypes(platform string) PlatformEventMetadataResponse {
	var result PlatformEventMetadataResponse
	ctl.s.apiRequest(&result, http.MethodGet, "/event-metadata/"+url.PathEscape(platform))
	return result
}

// GetEventMetadata fetches event schema for a specific platform and event type
func (ctl Conditions) GetEventMetadata(platform, eventType string) EventMetadataResponse {
	var result EventMetadataResponse
	ctl.s.apiRequest(&result, http.MethodGet, "/event-metadata/"+url.PathEscape(platform)+"/"+url.PathEscape(eventType))
	return result
}
