package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/service"
)

type W = http.ResponseWriter
type R = *http.Request
type A = *service.Actor

func (api *API) routes() {
	s := api.S
	h := api.handle

	// ---------- public / auth ----------
	h("GET /api/v1/health", public, func(w W, r R, a A) (any, error) { return s.Health(r.Context()) })
	h("GET /api/v1/config", public, func(w W, r R, a A) (any, error) {
		st, err := s.LoadSettings(r.Context())
		return map[string]any{"selfRegistrationEnabled": st.SelfRegistrationEnabled, "turnstileSiteKey": s.Cfg.TurnstileSiteKey,
			"appEnv": s.Cfg.AppEnv, "devMailbox": api.devMailboxEnabled(), "passwordMin": 6, "passwordMax": 14,
			"difficultyTable": st.DifficultyTable}, err
	})
	h("POST /api/v1/auth/login", public, func(w W, r R, a A) (any, error) {
		var in service.LoginInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		sess, err := s.Login(r.Context(), a, in)
		if err != nil {
			return nil, err
		}
		api.setSession(w, sess)
		return sess.User, nil
	})
	h("POST /api/v1/auth/refresh", public, func(w W, r R, a A) (any, error) {
		sess, err := s.Refresh(r.Context(), a, cookieValue(r, "qp_rt"))
		if err != nil {
			api.clearCookie(w, "qp_at", "/api")
			api.clearCookie(w, "qp_rt", "/api/v1/auth")
			return nil, err
		}
		api.setSession(w, sess)
		return sess.User, nil
	})
	h("POST /api/v1/auth/logout", public, func(w W, r R, a A) (any, error) {
		err := s.Logout(r.Context(), a, cookieValue(r, "qp_rt"))
		api.clearCookie(w, "qp_at", "/api")
		api.clearCookie(w, "qp_rt", "/api/v1/auth")
		return nil, err
	})
	h("POST /api/v1/auth/logout-all", access{allowMustChange: true}, func(w W, r R, a A) (any, error) {
		err := s.LogoutAll(r.Context(), a)
		api.clearCookie(w, "qp_at", "/api")
		api.clearCookie(w, "qp_rt", "/api/v1/auth")
		return nil, err
	})
	h("POST /api/v1/auth/change-password", access{allowMustChange: true}, func(w W, r R, a A) (any, error) {
		var in service.ChangePasswordInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		sess, err := s.ChangePassword(r.Context(), a, in)
		if err != nil {
			return nil, err
		}
		api.setSession(w, sess)
		return sess.User, nil
	})
	h("POST /api/v1/auth/register", public, func(w W, r R, a A) (any, error) {
		var in service.RegisterInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.Register(r.Context(), a, in)
	})
	h("POST /api/v1/auth/verify-email", public, func(w W, r R, a A) (any, error) {
		var in service.TokenInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.VerifyEmail(r.Context(), a, in)
	})
	h("POST /api/v1/auth/resend-verification", public, func(w W, r R, a A) (any, error) {
		var in service.EmailInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ResendVerification(r.Context(), a, in)
	})
	h("POST /api/v1/auth/forgot-password", public, func(w W, r R, a A) (any, error) {
		var in service.EmailInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ForgotPassword(r.Context(), a, in)
	})
	h("POST /api/v1/auth/reset-password", public, func(w W, r R, a A) (any, error) {
		var in service.TokenInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ResetPassword(r.Context(), a, in)
	})
	h("POST /api/v1/auth/accept-invite", public, func(w W, r R, a A) (any, error) {
		var in service.TokenInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.AcceptInvite(r.Context(), a, in)
	})
	h("GET /api/v1/me", access{allowMustChange: true}, func(w W, r R, a A) (any, error) { return s.Me(r.Context(), a) })
	h("GET /api/v1/me/attempts", anyUser, func(w W, r R, a A) (any, error) { return s.MyAttempts(r.Context(), a) })
	h("GET /api/v1/dev/mailbox", public, func(w W, r R, a A) (any, error) {
		if !api.devMailboxEnabled() {
			return nil, domain.ErrNotFound("Mailbox")
		}
		_, _ = s.Mail.ProcessDue(r.Context(), 50)
		return api.Mailbox.Recent(50), nil
	})

	// ---------- users ----------
	h("GET /api/v1/users", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		return s.ListUsers(r.Context(), a, service.UserFilter{Q: q(r, "q"), Role: q(r, "role"), Status: q(r, "status"),
			Deleted: qBool(r, "deleted"), Cursor: q(r, "cursor"), Limit: qInt(r, "limit")})
	})
	h("POST /api/v1/users", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		var in service.CreateUserInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateUser(r.Context(), a, in)
	})
	h("POST /api/v1/users/import", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		var in struct {
			Rows []service.CreateUserInput `json:"rows"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ImportUsers(r.Context(), a, in.Rows)
	})
	h("PATCH /api/v1/users/{id}", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		var in service.UpdateUserInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateUser(r.Context(), a, r.PathValue("id"), in)
	})
	h("DELETE /api/v1/users/{id}", perm(domain.PermUsersDelete), func(w W, r R, a A) (any, error) {
		return nil, s.DeleteUser(r.Context(), a, r.PathValue("id"))
	})
	h("POST /api/v1/users/{id}/restore", perm(domain.PermUsersDelete), func(w W, r R, a A) (any, error) {
		return nil, s.RestoreUser(r.Context(), a, r.PathValue("id"))
	})
	h("POST /api/v1/users/{id}/send-reset", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		return s.SendReset(r.Context(), a, r.PathValue("id"))
	})
	h("POST /api/v1/users/{id}/temp-password", perm(domain.PermUsersManage), func(w W, r R, a A) (any, error) {
		var in struct {
			TempPassword string `json:"tempPassword"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.SetTempPassword(r.Context(), a, r.PathValue("id"), in.TempPassword)
	})

	// ---------- taxonomy ----------
	h("GET /api/v1/taxonomy", perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) { return s.ListTaxonomy(r.Context()) })
	for _, kind := range []string{"subjects", "topics", "tags"} {
		k := kind
		h("GET /api/v1/"+k, perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) {
			t, err := s.ListTaxonomy(r.Context())
			switch k {
			case "subjects":
				return t.Subjects, err
			case "topics":
				return t.Topics, err
			}
			return t.Tags, err
		})
		h("POST /api/v1/"+k, perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
			var in service.CreateTaxonomyInput
			if err := decode(r, &in); err != nil {
				return nil, err
			}
			return s.CreateTaxonomy(r.Context(), a, k, in)
		})
	}

	// ---------- questions ----------
	h("GET /api/v1/questions", perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) {
		return s.ListQuestions(r.Context(), a, questionFilter(r, false))
	})
	h("GET /api/v1/questions/deleted", perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) {
		return s.ListQuestions(r.Context(), a, questionFilter(r, true))
	})
	h("POST /api/v1/questions", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in service.QuestionInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateQuestion(r.Context(), a, in)
	})
	availability := func(w W, r R, a A) (any, error) {
		var in service.AvailabilityInput
		if r.Method == http.MethodPost {
			if err := decode(r, &in); err != nil {
				return nil, err
			}
		} else {
			if f := q(r, "filters"); f != "" {
				if err := json.Unmarshal([]byte(f), &in.Filters); err != nil {
					return nil, domain.ErrInvalid("filters", "Invalid filters JSON")
				}
			}
			in.ExcludeUsedWithinDays = qInt(r, "excludeUsedWithinDays")
		}
		return s.QuestionAvailability(r.Context(), in)
	}
	h("GET /api/v1/questions/availability", perm(domain.PermQuestionsView), availability)
	h("POST /api/v1/questions/availability", perm(domain.PermQuestionsView), availability)
	h("POST /api/v1/questions/bulk", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in service.BulkInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.BulkQuestions(r.Context(), a, in)
	})
	h("GET /api/v1/questions/{id}", perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) {
		return s.GetQuestion(r.Context(), a, r.PathValue("id"))
	})
	h("PATCH /api/v1/questions/{id}", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in struct {
			service.QuestionInput
			Partial bool `json:"partial"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateQuestion(r.Context(), a, r.PathValue("id"), in.QuestionInput, in.Partial)
	})
	h("DELETE /api/v1/questions/{id}", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		return nil, s.DeleteQuestion(r.Context(), a, r.PathValue("id"))
	})
	h("POST /api/v1/questions/{id}/restore", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		return s.RestoreQuestion(r.Context(), a, r.PathValue("id"))
	})
	h("GET /api/v1/questions/{id}/versions", perm(domain.PermQuestionsView), func(w W, r R, a A) (any, error) {
		return s.QuestionVersions(r.Context(), r.PathValue("id"))
	})
	h("POST /api/v1/questions/{id}/versions/{n}/restore", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		n, _ := strconv.Atoi(r.PathValue("n"))
		return s.RestoreQuestionVersion(r.Context(), a, r.PathValue("id"), n)
	})

	// ---------- imports ----------
	h("GET /api/v1/imports", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		return s.ListImports(r.Context(), q(r, "cursor"), qInt(r, "limit"))
	})
	h("POST /api/v1/imports", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in service.CreateImportInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateImport(r.Context(), a, in)
	})
	h("GET /api/v1/imports/{id}", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		return s.GetImport(r.Context(), r.PathValue("id"), true)
	})
	h("POST /api/v1/imports/{id}/rows", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in service.ImportChunk
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ValidateImportChunk(r.Context(), a, r.PathValue("id"), in)
	})
	h("POST /api/v1/imports/{id}/commit", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		var in service.ImportChunk
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CommitImportChunk(r.Context(), a, r.PathValue("id"), in)
	})
	h("POST /api/v1/imports/{id}/undo", perm(domain.PermQuestionsEdit), func(w W, r R, a A) (any, error) {
		return s.UndoImport(r.Context(), a, r.PathValue("id"))
	})

	// ---------- papers ----------
	papers := perm(domain.PermPapersCreate)
	h("GET /api/v1/staff-directory", papers, func(w W, r R, a A) (any, error) { return s.StaffDirectory(r.Context(), a) })
	saveGroup := func(w W, r R, a A) (any, error) {
		var in service.TeacherGroup
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, s.SaveTeacherGroup(r.Context(), a, r.PathValue("id"), in)
	}
	h("POST /api/v1/teacher-groups", perm(domain.PermUsersManage), saveGroup)
	h("PUT /api/v1/teacher-groups/{id}", perm(domain.PermUsersManage), saveGroup)
	h("GET /api/v1/staff-shares/{resource}/{id}", papers, func(w W, r R, a A) (any, error) {
		return s.ListShares(r.Context(), a, r.PathValue("resource"), r.PathValue("id"))
	})
	h("PUT /api/v1/staff-shares/{resource}/{id}", papers, func(w W, r R, a A) (any, error) {
		var in struct {
			Grants []service.ShareGrant `json:"grants"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, s.SaveShares(r.Context(), a, r.PathValue("resource"), r.PathValue("id"), in.Grants)
	})
	h("GET /api/v1/papers", papers, func(w W, r R, a A) (any, error) {
		return s.ListPapers(r.Context(), a, service.PaperFilter{Q: q(r, "q"), Status: q(r, "status"), CreatedBy: q(r, "createdBy"),
			From: q(r, "from"), To: q(r, "to"), HasSession: q(r, "hasSession"), SubjectID: q(r, "subject"), Languages: splitFilter(q(r, "language")), Cursor: q(r, "cursor"), Limit: qInt(r, "limit")})
	})
	h("POST /api/v1/papers", papers, func(w W, r R, a A) (any, error) {
		var in service.GenerateInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.GeneratePaper(r.Context(), a, in)
	})
	h("POST /api/v1/papers/generate", papers, func(w W, r R, a A) (any, error) {
		var in service.GenerateInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.GeneratePaper(r.Context(), a, in)
	})
	h("GET /api/v1/papers/{id}", papers, func(w W, r R, a A) (any, error) { return s.GetPaper(r.Context(), a, r.PathValue("id")) })
	h("PATCH /api/v1/papers/{id}", papers, func(w W, r R, a A) (any, error) {
		var in struct {
			Details    service.PaperDetails `json:"details"`
			TemplateID string               `json:"templateId"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdatePaperDetails(r.Context(), a, r.PathValue("id"), in.Details, in.TemplateID)
	})
	h("DELETE /api/v1/papers/{id}", papers, func(w W, r R, a A) (any, error) { return nil, s.DeletePaper(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/papers/{id}/keep", papers, func(w W, r R, a A) (any, error) { return s.KeepPaper(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/papers/{id}/finalise", papers, func(w W, r R, a A) (any, error) { return s.FinalisePaper(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/papers/{id}/duplicate", papers, func(w W, r R, a A) (any, error) { return s.CopyPaper(r.Context(), a, r.PathValue("id"), false) })
	h("POST /api/v1/papers/{id}/revise", papers, func(w W, r R, a A) (any, error) { return s.CopyPaper(r.Context(), a, r.PathValue("id"), true) })
	h("POST /api/v1/papers/{id}/items", papers, func(w W, r R, a A) (any, error) {
		var in service.AddItemsInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.AddPaperItems(r.Context(), a, r.PathValue("id"), in)
	})
	h("PATCH /api/v1/papers/{id}/items/{itemId}", papers, func(w W, r R, a A) (any, error) {
		var in service.ItemPatch
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdatePaperItem(r.Context(), a, r.PathValue("id"), r.PathValue("itemId"), in)
	})
	h("DELETE /api/v1/papers/{id}/items/{itemId}", papers, func(w W, r R, a A) (any, error) {
		return s.RemovePaperItem(r.Context(), a, r.PathValue("id"), r.PathValue("itemId"))
	})
	h("POST /api/v1/papers/{id}/items/{itemId}/replace", papers, func(w W, r R, a A) (any, error) {
		var in service.ReplaceInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ReplacePaperItem(r.Context(), a, r.PathValue("id"), r.PathValue("itemId"), in)
	})
	h("PUT /api/v1/papers/{id}/order", papers, func(w W, r R, a A) (any, error) {
		var in service.OrderInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.ReorderPaper(r.Context(), a, r.PathValue("id"), in)
	})
	h("GET /api/v1/papers/{id}/render-model", papers, func(w W, r R, a A) (any, error) {
		return s.BuildRenderModel(r.Context(), a, r.PathValue("id"), strings.ToUpper(q(r, "set")), q(r, "kind"))
	})
	h("POST /api/v1/papers/{id}/exports", papers, func(w W, r R, a A) (any, error) {
		var in service.ExportInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, s.RecordExport(r.Context(), a, r.PathValue("id"), in)
	})

	// ---------- templates and blueprints ----------
	h("GET /api/v1/templates", perm(domain.PermTemplatesView), func(w W, r R, a A) (any, error) { return s.ListTemplates(r.Context(), a) })
	h("PUT /api/v1/templates/personal-default", perm(domain.PermTemplatesView), func(w W, r R, a A) (any, error) {
		var in struct {
			TemplateID string `json:"templateId"`
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, s.SetPersonalTemplate(r.Context(), a, in.TemplateID)
	})
	h("POST /api/v1/templates", papers, func(w W, r R, a A) (any, error) {
		var in service.TemplateInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateTemplate(r.Context(), a, in)
	})
	h("PATCH /api/v1/templates/{id}", papers, func(w W, r R, a A) (any, error) {
		var in service.TemplateInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateTemplate(r.Context(), a, r.PathValue("id"), in)
	})
	h("DELETE /api/v1/templates/{id}", papers, func(w W, r R, a A) (any, error) {
		return nil, s.DeleteTemplate(r.Context(), a, r.PathValue("id"))
	})
	h("POST /api/v1/templates/{id}/logo", papers, func(w W, r R, a A) (any, error) {
		var in service.LogoInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UploadLogo(r.Context(), a, r.PathValue("id"), in)
	})
	api.mux.HandleFunc("GET /api/v1/templates/{id}/logo/{slot}", func(w http.ResponseWriter, r *http.Request) {
		a := actorFrom(r)
		if a == nil || !a.Can(domain.PermTemplatesView) {
			writeErr(w, r, domain.ErrUnauthenticated("Please log in"))
			return
		}
		data, ct, err := s.Logo(r.Context(), r.PathValue("id"), r.PathValue("slot"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Cache-Control", "private, max-age=300")
		_, _ = w.Write(data)
	})
	h("GET /api/v1/blueprints", papers, func(w W, r R, a A) (any, error) { return s.ListBlueprints(r.Context()) })
	h("POST /api/v1/blueprints", papers, func(w W, r R, a A) (any, error) {
		var in service.BlueprintInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateBlueprint(r.Context(), a, in)
	})
	h("DELETE /api/v1/blueprints/{id}", papers, func(w W, r R, a A) (any, error) { return nil, s.DeleteBlueprint(r.Context(), a, r.PathValue("id")) })

	// ---------- rooms (online sessions) ----------
	h("GET /api/v1/rooms", papers, func(w W, r R, a A) (any, error) {
		return s.ListRooms(r.Context(), a, q(r, "status"), q(r, "paperId"), q(r, "cursor"), qInt(r, "limit"))
	})
	h("POST /api/v1/rooms", papers, func(w W, r R, a A) (any, error) {
		var in service.RoomInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.CreateRoom(r.Context(), a, in)
	})
	h("GET /api/v1/rooms/{id}", papers, func(w W, r R, a A) (any, error) { return s.GetRoom(r.Context(), a, r.PathValue("id")) })
	h("GET /api/v1/rooms/{id}/monitor", papers, func(w W, r R, a A) (any, error) { return s.GetRoom(r.Context(), a, r.PathValue("id")) })
	h("PATCH /api/v1/rooms/{id}", papers, func(w W, r R, a A) (any, error) {
		var in service.RoomInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateRoom(r.Context(), a, r.PathValue("id"), in)
	})
	h("DELETE /api/v1/rooms/{id}", papers, func(w W, r R, a A) (any, error) { return nil, s.DeleteRoom(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/rooms/{id}/open", papers, func(w W, r R, a A) (any, error) { return s.OpenRoom(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/rooms/{id}/close", papers, func(w W, r R, a A) (any, error) { return s.CloseRoom(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/rooms/{id}/archive", papers, func(w W, r R, a A) (any, error) { return s.ArchiveRoom(r.Context(), a, r.PathValue("id")) })
	h("GET /api/v1/rooms/{id}/results", papers, func(w W, r R, a A) (any, error) { return s.GetRoomResults(r.Context(), a, r.PathValue("id")) })
	h("GET /api/v1/rooms/{id}/grading", papers, func(w W, r R, a A) (any, error) { return s.GetGradingQueue(r.Context(), a, r.PathValue("id")) })
	h("PUT /api/v1/attempts/{id}/grades", papers, func(w W, r R, a A) (any, error) {
		var in service.GradesInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.SaveGrades(r.Context(), a, r.PathValue("id"), in)
	})

	// ---------- join and attempts (students and guests) ----------
	h("GET /api/v1/join/{code}", public, func(w W, r R, a A) (any, error) { return s.GetJoinInfo(r.Context(), a, r.PathValue("code")) })
	h("POST /api/v1/join/{code}", public, func(w W, r R, a A) (any, error) {
		var in service.JoinInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		if a.Role == domain.RoleGuest {
			a = &service.Actor{IP: a.IP, RequestID: a.RequestID}
		}
		res, err := s.Join(r.Context(), a, r.PathValue("code"), in)
		if err != nil {
			return nil, err
		}
		if res.GuestToken != "" {
			api.setCookie(w, "qp_guest", res.GuestToken, "/api/v1/attempts", res.GuestExp)
		}
		return res, nil
	})
	h("GET /api/v1/attempts/{id}", userOrGuest, func(w W, r R, a A) (any, error) { return s.GetAttempt(r.Context(), a, r.PathValue("id")) })
	h("PATCH /api/v1/attempts/{id}/answers", userOrGuest, func(w W, r R, a A) (any, error) {
		var in service.SaveAnswersInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.SaveAnswers(r.Context(), a, r.PathValue("id"), in)
	})
	h("POST /api/v1/attempts/{id}/submit", userOrGuest, func(w W, r R, a A) (any, error) { return s.SubmitAttempt(r.Context(), a, r.PathValue("id")) })
	h("POST /api/v1/attempts/{id}/events", userOrGuest, func(w W, r R, a A) (any, error) {
		var in service.EventInput
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, s.RecordEvent(r.Context(), a, r.PathValue("id"), in)
	})

	// ---------- administration ----------
	h("GET /api/v1/settings", perm(domain.PermSettingsManage), func(w W, r R, a A) (any, error) { return s.GetSettings(r.Context()) })
	h("PATCH /api/v1/settings", perm(domain.PermSettingsManage), func(w W, r R, a A) (any, error) {
		var in service.SettingsPatch
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateSettings(r.Context(), a, in)
	})
	h("GET /api/v1/mail-senders", perm(domain.PermSettingsManage), func(w W, r R, a A) (any, error) { return s.ListSenders(r.Context()) })
	h("PATCH /api/v1/mail-senders/{id}", perm(domain.PermSettingsManage), func(w W, r R, a A) (any, error) {
		var in service.SenderPatch
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return s.UpdateSender(r.Context(), a, r.PathValue("id"), in)
	})
	h("GET /api/v1/audit-logs", perm(domain.PermAuditView), func(w W, r R, a A) (any, error) {
		return s.ListAudit(r.Context(), q(r, "action"), q(r, "actor"), q(r, "entityType"), q(r, "entityId"), q(r, "from"), q(r, "to"), q(r, "cursor"), qInt(r, "limit"))
	})
	h("/api/", public, func(w W, r R, a A) (any, error) { return nil, domain.ErrNotFound("Endpoint") })
}

func (api *API) devMailboxEnabled() bool {
	return api.Mailbox != nil && (api.S.Cfg.AppEnv == "local" || api.S.Cfg.AppEnv == "test")
}

func questionFilter(r *http.Request, deleted bool) service.QuestionFilter {
	f := service.QuestionFilter{Group: q(r, "type"), Q: q(r, "q"), SubjectIDs: splitFilter(q(r, "subject")), TopicIDs: splitFilter(q(r, "topic")), TagIDs: splitFilter(q(r, "tag")),
		Languages: splitFilter(q(r, "language")),
		Untagged:  qBool(r, "untagged"), CreatedBy: q(r, "createdBy"), Status: q(r, "status"), Usage: q(r, "usage"), From: q(r, "from"),
		To: q(r, "to"), Sort: q(r, "sort"), Cursor: q(r, "cursor"), Limit: qInt(r, "limit"), Deleted: deleted}
	for _, d := range strings.Split(q(r, "difficulty"), ",") {
		if n, err := strconv.Atoi(strings.TrimSpace(d)); err == nil && n >= 1 && n <= 5 {
			f.Difficulty = append(f.Difficulty, n)
		}
	}
	if m := q(r, "marks"); m != "" {
		if v, err := strconv.ParseFloat(m, 64); err == nil {
			f.Marks = &v
		}
	}
	if ex := q(r, "exclude"); ex != "" {
		f.ExcludeIDs = strings.Split(ex, ",")
	}
	return f
}

func splitFilter(value string) []string {
	if value == "" {
		return nil
	}
	return strings.Split(value, ",")
}
